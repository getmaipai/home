// Decision 19: there is one place to talk. A person who types or follows /code lands on the one chat screen (New, with the chat list beside it),
// for a coding person and a chat-only person alike; the old Code screens live under /apps/code and open as chats.
import { Navigate, useLocation } from "react-router-dom";

export function CodeAlias() {
  const location = useLocation();
  return <Navigate to={{ pathname: "/chat", search: location.search }} replace />;
}
