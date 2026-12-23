import { useParams } from "react-router-dom";
import { TrackerList } from "./TrackerList";
import { TrackerPage } from "./TrackerPage";

/** HOME-11: /trackers lists them, /trackers/:id opens one. */
export function TrackersPage() {
  const { id } = useParams<{ id?: string }>();
  return id ? <TrackerPage key={id} id={id} /> : <TrackerList />;
}
