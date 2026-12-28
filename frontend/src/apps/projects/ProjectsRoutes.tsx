// J-ui: /projects and /projects/:id, for people with coding on. Anyone else (coding off, a child, a teen, a failed check) is sent home with no
// message: the screens carry no coding words for them, and nothing here is fetched before the access answer is in.
import { Navigate, Route, Routes } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, type Roster } from "@/lib/api";
import { isMinor } from "@/lib/audience";
import { RouteFallback } from "@/shell/RouteFallback";
import { ProjectDetailPage } from "./ProjectDetailPage";
import { ProjectsPage } from "./ProjectsPage";

export function ProjectsRoutes({ person }: { person: Roster }) {
  // A person whose band was not sent is not an adult: the band must be present and adult.
  const adult = person.age_band !== undefined && !isMinor(person);
  const access = useQuery({ queryKey: ["coding-access", person.id], queryFn: api.codingAccess, enabled: adult, retry: false });
  if (!adult) return <Navigate to="/" replace />;
  if (access.isPending) return <RouteFallback variant="list" />;
  if (access.isError || access.data?.allowed !== true) return <Navigate to="/" replace />;
  return <Routes><Route index element={<ProjectsPage person={person} />} /><Route path=":id" element={<ProjectDetailPage person={person} />} /><Route path="*" element={<Navigate to="/projects" replace />} /></Routes>;
}
