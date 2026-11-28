import type { CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { getIcon } from "@maipai/ui/src/icons";
import { i18n } from "@lingui/core";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { RouteSkeleton } from "@maipai/ui/src/primitives/RouteSkeleton";
import { api } from "@/lib/api";

const ChevronIcon = getIcon("chevron-right");

type Category = { id: string; title: string; color?: string; thumbnail?: string; summary?: string };

/** The Podcasts category grid, like Apple's Categories screen: a grey card per genre with a coloured icon square, the name, the followed-show count and a chevron. */
export function PodcastCategoriesPage() {
  const navigate = useNavigate();
  const categories = useQuery({ queryKey: ["podcasts", "categories"], queryFn: () => api.appData<Category[]>("podcasts", "directory", { scope: "categories" }), staleTime: 5 * 60_000 });
  if (categories.isPending) return <RouteSkeleton label={i18n._({ id: "Loading podcast categories", message: "Loading podcast categories" })} />;
  if (categories.isError || !categories.data?.length) return <EmptyState icon="compass" text={i18n._({ id: "Podcast categories are unavailable right now.", message: "Podcast categories are unavailable right now." })} actionLabel={i18n._({ id: "Search podcasts", message: "Search podcasts" })} onAction={() => navigate("/apps/podcasts/search")} />;
  return <section aria-label={i18n._({ id: "Categories", message: "Categories" })} className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
    {categories.data.map((category) => {
      const count = Number(category.summary ?? 0) || 0;
      return (
        <button key={category.id} type="button" onClick={() => navigate("/apps/podcasts/search", { state: { pageState: { genre: category.id, category: category.title } } })}
          className="flex items-center gap-3 rounded-xl bg-muted p-3 text-start outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
          {/* The tile colour comes from the category itself (set through --tile), so no theme token can name it. */}
          {/* eslint-disable-next-line shadcn/no-arbitrary-values */}
          <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-xl bg-[var(--tile)] bg-gradient-to-b from-white/25 to-black/20 bg-blend-soft-light" style={{ "--tile": category.color } as CSSProperties}>
            {category.thumbnail ? <img src={category.thumbnail} alt="" className="size-6" /> : null}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body font-semibold text-foreground">{category.title}</span>
            <span className="block truncate text-caption text-muted-foreground">{count === 1 ? i18n._({ id: "1 Followed Show", message: "1 Followed Show" }) : i18n._({ id: "{count} Followed Shows", message: "{count} Followed Shows", values: { count } })}</span>
          </span>
          <ChevronIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
      );
    })}
  </section>;
}
