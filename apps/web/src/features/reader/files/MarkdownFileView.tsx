import { useMemo, useRef } from "react";
import { Message } from "@/components/ui/message";
import { useTranslation } from "react-i18next";
import { Disclosure } from "@/components/ui/disclosure";
import { Pre } from "@/components/ui/pre";
import { useKeptReading } from "@/lib/kept-reading";
import { frontMatter } from "@/domain/front-matter";
import { MarkdownBody, type MarkdownTask } from "../MarkdownBody";

export type MarkdownFileProps = {
  text: string;
  task: MarkdownTask | null;
  sourceFile: string;
  onFollow: (id: string) => void;
};

/** A file's metadata and body share the original file identity for relative links and images. */
export function MarkdownFileView({ text, task, sourceFile, onFollow }: MarkdownFileProps) {
  const { t } = useTranslation("reader");
  const result = useMemo(() => frontMatter(text), [text]);
  const file = useRef<HTMLDivElement>(null);
  useKeptReading(file);
  const issueText = {
    unclosed: t("frontMatter.unclosed"), invalid: t("frontMatter.invalid"),
    unsupported: t("frontMatter.unsupported"), limit: t("frontMatter.limit"),
  };
  return <div ref={file} data-markdown-file>
    {result.kind === "parsed" && <div data-front-matter className="mb-type-block">
      {result.rows.length > 0 && <table aria-label={t("frontMatter.label")} className="w-full table-fixed border-collapse text-sm">
        <colgroup><col className="w-[28%]" /><col /></colgroup>
        <tbody>{result.rows.map((row, index) => <tr key={index}>
          <th scope="row" className="border border-line px-2 py-1 text-left align-top font-normal text-muted whitespace-pre-wrap [overflow-wrap:anywhere]">{row.key}</th>
          <td className="border border-line px-2 py-1 text-left align-top whitespace-pre-wrap [overflow-wrap:anywhere]">{row.value}</td>
        </tr>)}</tbody>
      </table>}
      <Disclosure key={text} className="mt-type-close text-sm text-muted" summary={t("frontMatter.source")}>
        <Pre className="mt-type-close text-ink">{result.raw}</Pre>
      </Disclosure>
    </div>}
    {result.kind === "fallback" && <div data-front-matter-fallback className="mb-type-block">
      <Message size="line" tone="caution" className="mb-type-close" title={issueText[result.issue]} />
      <Pre>{result.raw}</Pre>
    </div>}
    <MarkdownBody text={result.body} task={task} sourceFile={sourceFile} onFollow={onFollow} />
  </div>;
}
