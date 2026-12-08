//! User-owned launch settings. Dispatch may choose an agent, never its credentials
//! or permission mode. Read-only graph nodes remain read-only under any defaults.
use super::*;
use crate::model_options::ModelOptions;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub model_options: Option<ModelOptions>,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub permission_mode: Option<String>,
}

impl Config {
    pub fn validate(&self, kind: &str, db: &Database) -> Result<(), String> {
        if self.model.len() > 240 || self.model.chars().any(char::is_control) {
            return Err("模型名称无效".into());
        }
        if let Some(options) = &self.model_options {
            options.validate(kind)?;
        }
        if let Some(mode) = &self.permission_mode {
            crate::launch::permission(kind, mode)?;
        }
        if let Some(id) = &self.provider_id {
            if kind != "claude" || (id != "local" && !db.providers.iter().any(|p| &p.id == id)) {
                return Err("Claude Code API 配置不可用，请重新选择".into());
            }
        }
        Ok(())
    }
}

pub fn inherited<'a>(def: &'a Definition, agent_id: &str) -> Option<&'a Config> {
    if def.collaboration.enabled {
        def.collaboration
            .preferences
            .iter()
            .find(|p| p.agent_id == agent_id)
            .map(|p| &p.config)
    } else if def.default_agent_id == agent_id {
        Some(&def.default_config)
    } else {
        None
    }
}

pub fn read_only(kind: &str, mode: &str) -> bool {
    crate::launch::permission(kind, mode).ok() == crate::launch::permission(kind, "read-only").ok()
}

pub struct Resolved {
    pub model: String,
    pub options: ModelOptions,
    pub permission: String,
    pub provider_id: Option<String>,
}

pub fn resolve(
    def: &Definition,
    step: &Step,
    agent_id: &str,
    kind: &str,
) -> Result<Resolved, String> {
    let base = inherited(def, agent_id);
    let same_provider = step.provider_id.as_deref().is_none_or(|id| {
        id == base
            .and_then(|c| c.provider_id.as_deref())
            .unwrap_or("local")
    });
    let model_base = base.filter(|_| same_provider);
    let model = if step.model.is_empty() {
        model_base.map(|c| c.model.clone()).unwrap_or_default()
    } else {
        step.model.clone()
    };
    // An explicitly selected model must not inherit tuning for a different model.
    let options = step
        .model_options
        .as_ref()
        .or_else(|| {
            model_base
                .filter(|c| step.model.is_empty() || step.model == c.model)
                .and_then(|c| c.model_options.as_ref())
        })
        .cloned()
        .unwrap_or_default();
    options.validate(kind)?;
    let mode = step
        .permission_mode
        .as_deref()
        .or_else(|| base.and_then(|c| c.permission_mode.as_deref()));
    if step.permission == "read-only"
        && step
            .permission_mode
            .as_deref()
            .is_some_and(|m| !read_only(kind, m))
    {
        return Err("只读节点不能使用可写权限模式".into());
    }
    let permission = crate::launch::permission(
        kind,
        if step.permission == "read-only" {
            "read-only"
        } else {
            mode.unwrap_or(&step.permission)
        },
    )?;
    let provider_id = step
        .provider_id
        .as_ref()
        .or_else(|| base.and_then(|c| c.provider_id.as_ref()))
        .filter(|id| kind == "claude" && id.as_str() != "local")
        .cloned();
    Ok(Resolved {
        model,
        options,
        permission,
        provider_id,
    })
}
