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
  return <section aria-label={i18n._({ id: "Categories", message: "Categories" })} className="grid grid-cols-2 gap-x-4 gap-y-6 p-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
    {categories.data.map((category) => (
      <button key={category.id} type="button" onClick={() => navigate("/apps/podcasts/search", { state: { pageState: { genre: category.id, category: category.title } } })}
        className="group flex min-w-0 flex-col gap-2 text-start outline-none">
        {/* The tile colour comes from the category itself (set through --tile), so no theme token can name it. */}
        {/* eslint-disable-next-line shadcn/no-arbitrary-values */}
        <span aria-hidden="true" className="grid aspect-square w-full place-items-center overflow-hidden rounded-lg bg-[var(--tile)] transition-transform group-active:scale-95 group-focus-visible:ring-2 group-focus-visible:ring-ring" style={{ "--tile": category.color } as CSSProperties}>
          {category.thumbnail ? <img src={category.thumbnail} alt="" className="size-1/2 object-contain opacity-90" /> : null}
        </span>
        <span className="truncate text-body font-medium text-foreground">{category.title}</span>
      </button>
    ))}
  </section>;
}
