import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { i18n } from "@lingui/core";
import { CategoryTiles } from "@maipai/ui/src/primitives/MusicBlocks";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { RouteSkeleton } from "@maipai/ui/src/primitives/RouteSkeleton";
import { api } from "@/lib/api";

type Category = { id: string; title: string; color?: string; thumbnail?: string };

/** Home-side media slot for category art: the schema renderer correctly rejects remote art, but its localPicture helper
 * also drops safe embedded SVG data URLs. The kit's CategoryTiles remains the visual and interaction primitive. */
export function PodcastCategoriesPage() {
  const navigate = useNavigate();
  const categories = useQuery({ queryKey: ["podcasts", "categories"], queryFn: () => api.appData<Category[]>("podcasts", "directory", { scope: "categories" }), staleTime: 5 * 60_000 });
  if (categories.isPending) return <RouteSkeleton label={i18n._({ id: "Loading podcast categories", message: "Loading podcast categories" })} />;
  if (categories.isError || !categories.data?.length) return <EmptyState icon="compass" text={i18n._({ id: "Podcast categories are unavailable right now.", message: "Podcast categories are unavailable right now." })} actionLabel={i18n._({ id: "Search podcasts", message: "Search podcasts" })} onAction={() => navigate("/apps/podcasts/search")} />;
  return <CategoryTiles label={i18n._({ id: "Categories", message: "Categories" })} items={categories.data.map((category) => ({ id: category.id, title: category.title, color: category.color, art: category.thumbnail ? <img src={category.thumbnail} alt="" aria-hidden="true" /> : undefined }))} onSelect={(item) => {
    const category = categories.data.find((row) => row.id === item.id);
    if (category) navigate("/apps/podcasts/search", { state: { pageState: { genre: category.id, category: category.title } } });
  }} />;
}
