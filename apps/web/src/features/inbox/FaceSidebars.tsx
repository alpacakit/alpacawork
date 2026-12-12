import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { groupOf } from "@/domain/automations";
import { useAutomationListLayout } from "@/features/automations/list";
import { clearAutomationFilters, openAutomation, showAutomationsTab } from "@/features/automations/open";
import { automationChoices, isFiltering } from "@/features/automations/AutomationFilters";
import { automationsHome, triggers, type AutomationsPane } from "@/features/automations/place";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";

const TRIGGER_ICONS: Record<(typeof triggers)[number], IconName> = {
  schedule: "unread",
  state: "swap",
  message: "chat",
  run: "activity",
  signal: "reload",
};

const FACE_ROW = "flex w-full cursor-pointer items-center gap-(--inbox-sp-1) text-start";

export function AutomationsSidebar() {
  const { t } = useTranslation("ui");
  const { t: ta } = useTranslation("automations");
  const place = useViewStore((state) => state.automations) ?? automationsHome;
  const selectedAuto = useViewStore((state) => state.automation?.id ?? null);
  const { automations, facts, query } = useAutomationListLayout(place);
  const list = automations ?? [];
  const hasFilter = isFiltering(place, query);
  const { choose, countFor } = automationChoices(place, facts, query);

  const setViewTab = (tab: AutomationsPane) => {
    if (useViewStore.getState().automation) useViewStore.getState().closeReader();
    showAutomationsTab(tab);
  };

  const views: { id: AutomationsPane; icon: IconName; label: string }[] = [
    { id: "list", icon: "rows", label: t("inbox.automationsTabList") },
    { id: "runs", icon: "history", label: t("inbox.automationsTabRuns") },
    { id: "calendar", icon: "unread", label: t("inbox.automationsTabCalendar") },
  ];

  return (
    <div className="flex flex-col gap-(--inbox-sp-4) py-(--inbox-sp-2)">
      {/* 1. Primary view navigation */}
      <section>
        <p data-inbox-face-heading className="m-0 mb-(--inbox-sp-1) ps-(--inbox-list-lead) pe-(--inbox-row-inset)">{t("inbox.automationsViews")}</p>
        <div className="flex flex-col gap-(--inbox-sp-0)">
          {views.map((item) => {
            const active = !selectedAuto && place.tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-inbox-scan-row
                data-active={active || undefined}
                aria-current={active ? "page" : undefined}
                onClick={() => setViewTab(item.id)}
                className={FACE_ROW}
              >
                <Icon name={item.icon} className="size-(--inbox-sp-4) flex-none" />
                <span data-inbox-row-title className="min-w-0 flex-1 truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. Trigger filter menu */}
      <section>
        <div className="mb-(--inbox-sp-1) flex items-center justify-between ps-(--inbox-list-lead) pe-(--inbox-row-inset)">
          <p data-inbox-face-heading className="m-0">{t("inbox.automationsTriggers")}</p>
          {hasFilter && (
            <button
              type="button"
              onClick={clearAutomationFilters}
              className="cursor-pointer rounded-sm px-(--inbox-sp-2) py-(--inbox-sp-0) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] text-muted hover:bg-hover hover:text-ink"
            >
              {ta("list.clearFilters")}
            </button>
          )}
        </div>
        <div className="flex flex-col gap-(--inbox-sp-0)">
          <button
            type="button"
            data-inbox-scan-row
            data-active={!place.trigger || undefined}
            aria-pressed={!place.trigger}
            onClick={() => choose("trigger", undefined)}
            className={FACE_ROW}
          >
            <Icon name="empty" className="size-(--inbox-list-icon) flex-none" />
            <span data-inbox-row-title className="min-w-0 flex-1 truncate">{t("inbox.automationsAllTriggers")}</span>
            <span className="text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] tabular-nums text-soft">{countFor("trigger", undefined)}</span>
          </button>
          {triggers.map((tr) => {
            const count = countFor("trigger", tr);
            const active = place.trigger === tr;
            return (
              <button
                key={tr}
                type="button"
                data-inbox-scan-row
                data-active={active || undefined}
                aria-pressed={active}
                onClick={() => choose("trigger", tr)}
                className={cn(FACE_ROW, !active && count === 0 && "text-soft")}
              >
                <Icon name={TRIGGER_ICONS[tr]} className="size-(--inbox-list-icon) flex-none text-muted" />
                <span data-inbox-row-title className="min-w-0 flex-1 truncate">{ta(`filter.trigger.${tr}`)}</span>
                <span className="text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] tabular-nums text-soft">{count}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Registered automations directory */}
      <section>
        <div className="mb-(--inbox-sp-1) flex items-center justify-between ps-(--inbox-list-lead) pe-(--inbox-row-inset)">
          <p data-inbox-face-heading className="m-0">{t("inbox.automationsRegistered")}</p>
          <span className="text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] tabular-nums text-soft">{list.length}</span>
        </div>
        {list.length === 0 ? (
          <p className="m-0 ps-(--inbox-list-lead) pe-(--inbox-row-inset) py-(--inbox-sp-2) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] text-soft">{t("inbox.automationsEmpty")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-(--inbox-sp-0) p-0">
            {list.map((item) => {
              const group = groupOf(item);
              const active = selectedAuto === item.id;
              const dotColor =
                group === "attention" ? "bg-error" : group === "on" ? "bg-working" : "bg-muted/40";
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    data-inbox-scan-row
                    data-active={active || undefined}
                    aria-current={active ? "true" : undefined}
                    onClick={() => openAutomation(item.id)}
                    className={FACE_ROW}
                  >
                    <span aria-hidden="true" className={cn("size-(--inbox-sp-2) flex-none rounded-xs", dotColor)} />
                    <TaskId id={item.id} className="flex-none text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] tabular-nums text-soft" />
                    <span data-inbox-row-title className="min-w-0 flex-1 truncate">{item.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
