// The sign-in for an agent that signs in with a link and a one-time code. The program on the hub runs it; the person types the code at the
// provider. Home asks for no password and never reads the login.
import { i18n } from "@lingui/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { codingAccountsApi, type ConnectView } from "@/apps/settings/codingAccountsApi";

const t = (message: string) => i18n._({ id: message, message });
const running = (view: ConnectView | undefined) => view?.state === "starting" || view?.state === "waiting";

/** The attempt and the three things a person can do with it. One query per person, so the row and the panel below it agree. */
export function useAgentSignIn(personId: string, connected: boolean) {
  const client = useQueryClient();
  const key = ["coding-connect", personId];
  const refresh = () => client.invalidateQueries({ queryKey: ["coding-accounts", personId] });
  const attempt = useQuery({
    queryKey: key,
    queryFn: async () => {
      const view = await codingAccountsApi.connectState("codex");
      if (view.state === "signed_in") await refresh();
      return view;
    },
    enabled: !connected,
    retry: false,
    refetchInterval: (query) => (running(query.state.data) ? 2000 : false),
  });
  const set = (view: ConnectView) => client.setQueryData(key, view);
  const connect = useMutation({ mutationFn: () => codingAccountsApi.connect("codex"), onSuccess: async (view) => { set(view); if (view.state === "signed_in") await refresh(); } });
  const cancel = useMutation({ mutationFn: () => codingAccountsApi.cancelConnect("codex"), onSuccess: set });
  const disconnect = useMutation({ mutationFn: () => codingAccountsApi.disconnect("codex"), onSuccess: async () => { client.removeQueries({ queryKey: key }); await refresh(); } });
  const view = attempt.data;
  const failed = connect.isError || disconnect.isError;
  const message = failed ? t("That did not work. Check that Home is running, then try again.") : view?.state === "failed" || view?.state === "timed_out" ? view.message : null;
  return { view, connect, cancel, disconnect, message, waiting: running(view) };
}
