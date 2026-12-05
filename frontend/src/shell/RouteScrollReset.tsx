import { useEffect } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

/** Start new route visits at the top while leaving browser history restoration alone. */
export function RouteScrollReset() {
  const navigationType = useNavigationType();
  const { key } = useLocation();

  useEffect(() => {
    if (navigationType !== "POP") window.scrollTo(0, 0);
  }, [key, navigationType]);

  return null;
}
