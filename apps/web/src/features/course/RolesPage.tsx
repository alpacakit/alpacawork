import { useTranslation } from "react-i18next";
import { Sentences } from "@/components/ui/sentences";
import { RolesPicture } from "@/features/guide/RolesPicture";

/** Who does what: the picture, and each role in words. */
export function RolesPage() {
  const { t } = useTranslation(["chrome", "reader"]);
  const name = (role: "coordinator" | "self" | "member") => t(`reader:reportFeed.row.tag.${role}`);
  // Each written out, so the extractor reads the keys.
  const roles = [[name("coordinator"), t("howItWorks.coordinator")], [name("self"), t("howItWorks.owner")],
    [name("member"), t("howItWorks.member")]] as const;
  return <>
    <h1 className="m-0 text-display font-semibold">{t("howItWorks.title")}</h1>
    <div className="@container/roles rounded-box border border-line px-6 py-4"><RolesPicture /></div>
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-read">
      {roles.map(([role, words]) => <div key={role} className="contents">
        <dt className="font-semibold whitespace-nowrap">{role}</dt><dd className="m-0"><Sentences words={words} /></dd></div>)}
    </dl>
    <p className="m-0 text-sm text-muted"><Sentences words={t("howItWorks.child")} /></p>
  </>;
}
