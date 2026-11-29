import { useLocation, useNavigate } from "react-router-dom";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { getIcon } from "@maipai/ui/src/icons";

const ChevronIcon = getIcon("chevron-down");

const t = (id: string) => i18n._({ id, message: id });

type Option = { value: string; label: string };

/** Apple's filter and sort pills, on one line above a show's episodes. A choice goes into the page's state (router state and address), which the episode list below reads. */
export function PodcastShowToolbar() {
  const location = useLocation();
  const navigate = useNavigate();
  const arrived = (location.state as { pageState?: Record<string, unknown> } | null)?.pageState ?? {};
  const query = new URLSearchParams(location.search);
  const read = (key: string, fallback: string) => String(arrived[key] ?? query.get(key) ?? fallback);
  const order = read("order", "latest");
  const filter = read("filter", "all");
  const choose = (key: string, value: string) => {
    const next: Record<string, unknown> = { ...Object.fromEntries(query), ...arrived, [key]: value };
    // The address changes with the choice: the shell reads the address as the truth, so a choice that left the old one behind was put back (Oldest to Newest did nothing).
    const params = new URLSearchParams(location.search);
    params.set(key, value);
    navigate(`${location.pathname}?${params.toString()}`, { replace: true, state: { ...(location.state as object | null), pageState: next } });
  };
  const filters: Option[] = [{ value: "all", label: t("All episodes") }, { value: "unplayed", label: t("Unplayed") }];
  const orders: Option[] = [{ value: "latest", label: t("Newest") }, { value: "oldest", label: t("Oldest") }, { value: "top", label: t("Top") }, { value: "seasons", label: t("Seasons") }];
  const pill = (name: string, key: string, current: string, options: Option[]) => <DropdownMenu>
    <DropdownMenuTrigger asChild><Button type="button" variant="secondary" size="sm" aria-label={`${name}: ${options.find((option) => option.value === current)?.label ?? ""}`}>{options.find((option) => option.value === current)?.label}<ChevronIcon aria-hidden="true" className="size-4" /></Button></DropdownMenuTrigger>
    <DropdownMenuContent align="start"><DropdownMenuRadioGroup value={current} onValueChange={(value) => choose(key, value)}>{options.map((option) => <DropdownMenuRadioItem key={option.value} value={option.value}>{option.label}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></DropdownMenuContent>
  </DropdownMenu>;
  return <div data-slot="podcast-show-toolbar" className="flex flex-wrap items-center gap-2 px-4 pt-2">
    {pill(t("Filter"), "filter", filter, filters)}
    {pill(t("Sort"), "order", order, orders)}
  </div>;
}
