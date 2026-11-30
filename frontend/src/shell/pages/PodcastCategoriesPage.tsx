import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { getIcon } from "@maipai/ui/src/icons";
import { i18n } from "@lingui/core";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { RouteSkeleton } from "@maipai/ui/src/primitives/RouteSkeleton";
import { api } from "@/lib/api";

const ChevronIcon = getIcon("chevron-right");

type Category = { id: string; title: string; summary?: string };

/** The Podcasts category list: plain rows in one card, two columns from a wide screen up, the name and a chevron. A count shows only for a category the household follows a show in (never "0"). */
export function PodcastCategoriesPage() {
  const navigate = useNavigate();
  const categories = useQuery({ queryKey: ["podcasts", "categories"], queryFn: () => api.appData<Category[]>("podcasts", "directory", { scope: "categories" }), staleTime: 5 * 60_000 });
  if (categories.isPending) return <RouteSkeleton label={i18n._({ id: "Loading podcast categories", message: "Loading podcast categories" })} />;
  if (categories.isError || !categories.data?.length) return <EmptyState icon="compass" text={i18n._({ id: "Podcast categories are unavailable right now.", message: "Podcast categories are unavailable right now." })} actionLabel={i18n._({ id: "Retry", message: "Retry" })} onAction={() => void categories.refetch()} />;
  return <section aria-label={i18n._({ id: "Categories", message: "Categories" })} className="p-4">
    <ul className="grid grid-cols-1 overflow-hidden rounded-xl border border-border bg-card lg:grid-cols-2 lg:[&>li:nth-child(odd)]:border-e lg:[&>li]:border-b-0 [&>li]:border-b [&>li]:border-border">
      {categories.data.map((category) => {
        const count = Number(category.summary ?? 0) || 0;
        return (
          <li key={category.id}>
            <button type="button" onClick={() => navigate("/apps/podcasts/search", { state: { pageState: { genre: category.id, category: category.title } } })}
              className="flex min-h-12 w-full items-center gap-3 px-4 py-3 text-start outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
              <span className="min-w-0 flex-1 truncate text-body text-foreground">{category.title}</span>
              {count > 0 ? <span className="shrink-0 text-caption text-muted-foreground">{count === 1 ? i18n._({ id: "1 show", message: "1 show" }) : i18n._({ id: "{count} shows", message: "{count} shows", values: { count } })}</span> : null}
              <ChevronIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </li>
        );
      })}
    </ul>
  </section>;
}
