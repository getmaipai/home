// The sign-in for an outside agent. The program on the hub runs it: Codex shows a code the person types at the provider, Claude Code takes back
// the code the provider shows. Home asks for no password and never reads the login.
import { i18n } from "@lingui/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { codingAccountsApi, type ConnectView, type SignInAgent } from "@/apps/settings/codingAccountsApi";

const t = (message: string) => i18n._({ id: message, message });
const running = (view: ConnectView | undefined) => view?.state === "starting" || view?.state === "waiting";

/** The attempt and the three things a person can do with it. One query per person, so the row and the panel below it agree. */
export function useAgentSignIn(personId: string, connected: boolean, agent: SignInAgent = "codex") {
  const client = useQueryClient();
  const key = ["coding-connect", personId, agent];
  // The composer's picker holds each program's lists: a sign-in or a sign-out changes them at once.
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: ["coding-accounts", personId] }), client.resetQueries({ queryKey: ["code-worker-options"] })]);
  const attempt = useQuery({
    queryKey: key,
    queryFn: async () => {
      const view = await codingAccountsApi.connectState(agent);
      if (view.state === "signed_in") await refresh();
      return view;
    },
    enabled: !connected,
    retry: false,
    refetchInterval: (query) => (running(query.state.data) ? 2000 : false),
  });
  const set = (view: ConnectView) => client.setQueryData(key, view);
  const connect = useMutation({ mutationFn: () => codingAccountsApi.connect(agent), onSuccess: async (view) => { set(view); if (view.state === "signed_in") await refresh(); } });
  const submit = useMutation({ mutationFn: codingAccountsApi.submitCode, gcTime: 0, onSuccess: async (view) => { set(view); if (view.state === "signed_in") await refresh(); } });
  const cancel = useMutation({ mutationFn: () => codingAccountsApi.cancelConnect(agent), onSuccess: set });
  const disconnect = useMutation({ mutationFn: () => codingAccountsApi.disconnect(agent), onSuccess: async () => { client.removeQueries({ queryKey: key }); await refresh(); } });
  const view = attempt.data;
  const failed = connect.isError || submit.isError || disconnect.isError;
  const message = failed ? t("That did not work. Check that Home is running, then try again.") : view?.state === "failed" || view?.state === "timed_out" ? view.message : null;
  return { view, connect, submit, cancel, disconnect, message, waiting: running(view) };
}
