import type { Extension } from "./extensions/types";
import { filterTasks, topLevelTasks, type Task } from "./types";
import { navigationTasks } from "./taskNavigation";
import type { WorkspaceMarks } from "./organization";

export function workspaceSearch({
  tasks,
  projects,
  extensions,
  query,
  marks,
}: {
  tasks: Task[];
  projects: string[];
  extensions: Extension[];
  query: string;
  marks: WorkspaceMarks;
}) {
  const q = query.trim().toLocaleLowerCase();
  const matches = (value: string) => value.toLocaleLowerCase().includes(q);
  return {
    tasks: navigationTasks(
      filterTasks(
        q ? tasks : topLevelTasks(tasks).filter((task) => !task.archived),
        q,
      ),
      marks,
    ).slice(0, 40),
    projects: [...new Set(projects)].filter(matches).slice(0, 20),
    commands: extensions
      .filter((extension) => extension.enabled)
      .flatMap((extension) =>
        extension.manifest.contributes.commands
          .filter((command) =>
            matches(`${command.title} ${extension.manifest.name}`),
          )
          .map((command) => ({
            id: `${extension.manifest.id}:${command.id}`,
            title: command.title,
            plugin: extension.manifest.id,
            name: extension.manifest.name,
            view: command.view,
            icon: extension.manifest.contributes.views.find(
              (view) => view.id === command.view,
            )?.icon,
          })),
      )
      .slice(0, 20),
  };
}
