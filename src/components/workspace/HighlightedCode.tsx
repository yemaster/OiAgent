import { memo, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import "./code-block.css";

/** Shared syntax rendering without adding a code block's header or layout. */
export const HighlightedCode = memo(function HighlightedCode({
  text,
  language = "",
}: {
  text: string;
  language?: string;
}) {
  const [result, setResult] = useState<{
    text: string;
    language: string;
    html: string;
  }>();
  const root = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(
    typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    if (visible || !root.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible || !language || text.length > 50_000) return;
    const abort = new AbortController();
    // Coalesce streaming updates and keep the syntax engine out of startup.
    const timer = setTimeout(() => {
      void import("@/lib/codeHighlightClient")
        .then(({ highlightOffThread }) =>
          highlightOffThread(text, language, abort.signal),
        )
        .then((html) => {
          if (!abort.signal.aborted && html !== null)
            setResult({ text, language, html });
        })
        .catch(() => {
          /* Plain text remains readable if the chunk cannot load. */
        });
    }, 100);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [text, language, visible]);
  const html =
    result?.text === text && result.language === language
      ? result.html
      : undefined;
  const className = cn("syntax-highlight", language && `language-${language}`);
  return html === undefined ? (
    <code ref={root} className={className}>
      {text}
    </code>
  ) : (
    // Only highlight.js output goes here; it escapes all source markup.
    <code
      ref={root}
      className={className}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
