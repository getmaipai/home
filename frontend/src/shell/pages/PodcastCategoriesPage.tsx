import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { i18n } from "@lingui/core";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { RouteSkeleton } from "@maipai/ui/src/primitives/RouteSkeleton";
import { api } from "@/lib/api";

type Category = { id: string; title: string; color?: string };

/** The Podcasts category grid: one picture per genre (generated once, kept in public/podcast-genres), the name over its lower edge.
 * The tile's own colour shows until the picture has loaded or when it is missing. */
export function PodcastCategoriesPage() {
  const navigate = useNavigate();
  const categories = useQuery({ queryKey: ["podcasts", "categories"], queryFn: () => api.appData<Category[]>("podcasts", "directory", { scope: "categories" }), staleTime: 5 * 60_000 });
  if (categories.isPending) return <RouteSkeleton label={i18n._({ id: "Loading podcast categories", message: "Loading podcast categories" })} />;
  if (categories.isError || !categories.data?.length) return <EmptyState icon="compass" text={i18n._({ id: "Podcast categories are unavailable right now.", message: "Podcast categories are unavailable right now." })} actionLabel={i18n._({ id: "Search podcasts", message: "Search podcasts" })} onAction={() => navigate("/apps/podcasts/search")} />;
  return <section aria-label={i18n._({ id: "Categories", message: "Categories" })} className="grid grid-cols-2 gap-4 p-4 md:grid-cols-3 xl:grid-cols-4">
    {categories.data.map((category) => (
      <button key={category.id} type="button" onClick={() => navigate("/apps/podcasts/search", { state: { pageState: { genre: category.id, category: category.title } } })}
        className="group relative aspect-[3/2] overflow-hidden rounded-2xl bg-muted text-left outline-none focus-visible:ring-2 focus-visible:ring-ring" style={category.color ? { backgroundColor: category.color } : undefined}>
        <img src={`/podcast-genres/${encodeURIComponent(category.id)}.jpg`} alt="" loading="lazy" className="absolute inset-0 size-full object-cover transition-transform duration-300 group-hover:scale-105" onError={(event) => { event.currentTarget.style.display = "none"; }} />
        <span aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent" />
        <span className="absolute inset-x-0 bottom-0 p-3 text-title font-semibold text-white">{category.title}</span>
      </button>
    ))}
  </section>;
}
