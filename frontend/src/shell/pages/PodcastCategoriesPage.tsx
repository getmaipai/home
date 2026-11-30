import type { CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { i18n } from "@lingui/core";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { RouteSkeleton } from "@maipai/ui/src/primitives/RouteSkeleton";
import { api } from "@/lib/api";

type Category = { id: string; title: string; color?: string; thumbnail?: string };

/** The Podcasts category grid, like Apple Music's Browse: a bold coloured tile per genre with the name bottom-left in white and a large tilted icon bottom-right that bleeds off the corner. */
export function PodcastCategoriesPage() {
  const navigate = useNavigate();
  const categories = useQuery({ queryKey: ["podcasts", "categories"], queryFn: () => api.appData<Category[]>("podcasts", "directory", { scope: "categories" }), staleTime: 5 * 60_000 });
  if (categories.isPending) return <RouteSkeleton label={i18n._({ id: "Loading podcast categories", message: "Loading podcast categories" })} />;
  if (categories.isError || !categories.data?.length) return <EmptyState icon="compass" text={i18n._({ id: "Podcast categories are unavailable right now.", message: "Podcast categories are unavailable right now." })} actionLabel={i18n._({ id: "Retry", message: "Retry" })} onAction={() => void categories.refetch()} />;
  return <section aria-label={i18n._({ id: "Categories", message: "Categories" })} className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
    {categories.data.map((category) => (
      /* The tile colour comes from the category itself (set through --tile), so no theme token can name it. */
      <button key={category.id} type="button" onClick={() => navigate("/apps/podcasts/search", { state: { pageState: { genre: category.id, category: category.title } } })}
        // eslint-disable-next-line shadcn/no-arbitrary-values
        className="group relative bg-[var(--tile)] aspect-video overflow-hidden rounded-xl bg-gradient-to-br from-white/20 to-black/25 p-3 text-start text-white shadow-sm outline-none transition-transform active:scale-95 focus-visible:ring-2 focus-visible:ring-ring"
        style={{ "--tile": category.color } as CSSProperties}>
        <span className="relative z-10 block text-row font-bold leading-tight">{category.title}</span>
        {category.thumbnail ? <img src={category.thumbnail} alt="" aria-hidden="true" className="absolute -bottom-3 -end-3 size-20 rotate-12 rounded-md object-contain opacity-90 shadow-lg transition-transform group-hover:rotate-6 group-hover:scale-105" /> : null}
      </button>
    ))}
  </section>;
}
