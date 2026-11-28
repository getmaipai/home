import type { CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { i18n } from "@lingui/core";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { RouteSkeleton } from "@maipai/ui/src/primitives/RouteSkeleton";
import { api } from "@/lib/api";

type Category = { id: string; title: string; color?: string; thumbnail?: string };

/** The Podcasts category grid, like Apple's Browse: a calm colour tile per genre, the name top left, a small line icon bottom right. */
export function PodcastCategoriesPage() {
  const navigate = useNavigate();
  const categories = useQuery({ queryKey: ["podcasts", "categories"], queryFn: () => api.appData<Category[]>("podcasts", "directory", { scope: "categories" }), staleTime: 5 * 60_000 });
  if (categories.isPending) return <RouteSkeleton label={i18n._({ id: "Loading podcast categories", message: "Loading podcast categories" })} />;
  if (categories.isError || !categories.data?.length) return <EmptyState icon="compass" text={i18n._({ id: "Podcast categories are unavailable right now.", message: "Podcast categories are unavailable right now." })} actionLabel={i18n._({ id: "Search podcasts", message: "Search podcasts" })} onAction={() => navigate("/apps/podcasts/search")} />;
  return <section aria-label={i18n._({ id: "Categories", message: "Categories" })} className="grid grid-cols-2 gap-3 p-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
    {categories.data.map((category) => (
      <button key={category.id} type="button" onClick={() => navigate("/apps/podcasts/search", { state: { pageState: { genre: category.id, category: category.title } } })}
        className="group relative h-24 overflow-hidden rounded-xl bg-[var(--tile)] text-left outline-none transition-transform hover:scale-[1.02] focus-visible:ring-2 focus-visible:ring-ring" style={{ "--tile": category.color } as CSSProperties}>
        <span aria-hidden="true" className="absolute inset-0 bg-gradient-to-br from-white/10 to-black/25" />
        <span className="absolute start-3 top-2.5 pe-2 text-body font-semibold text-white">{category.title}</span>
        {category.thumbnail ? <img src={category.thumbnail} alt="" aria-hidden="true" className="absolute bottom-2 end-2 size-9 opacity-90" /> : null}
      </button>
    ))}
  </section>;
}
