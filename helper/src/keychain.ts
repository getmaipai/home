// The helper's key lives in the macOS Keychain and nowhere else (threat P3). It is handed to `security -i` on stdin, never on a command line.
export function keychain(service: string = process.env.MAIPAI_HELPER_KEYCHAIN_SERVICE ?? "com.maipai.helper") {
  const tool = "/usr/bin/security";
  const account = "helper-key";
  return {
    async set(key: string): Promise<void> {
      if (!/^[A-Za-z0-9_.=+/-]{8,512}$/.test(key) || !/^[A-Za-z0-9_.-]+$/.test(service)) throw new Error("The hub sent a key this computer cannot store. Pair again.");
      const p = Bun.spawn([tool, "-i"], { stdin: new TextEncoder().encode(`add-generic-password -U -s ${service} -a ${account} -w ${key}\n`), stdout: "ignore", stderr: "ignore" });
      await p.exited;
      if ((await this.get()) !== key) throw new Error("The Keychain did not save the key. Unlock your login keychain, then pair again.");
    },
    async get(): Promise<string | null> {
      const p = Bun.spawn([tool, "find-generic-password", "-s", service, "-a", account, "-w"], { stdout: "pipe", stderr: "ignore" });
      const out = await new Response(p.stdout).text();
      return (await p.exited) === 0 ? out.replace(/\n$/, "") : null;
    },
    async remove(): Promise<void> {
      await Bun.spawn([tool, "delete-generic-password", "-s", service, "-a", account], { stdout: "ignore", stderr: "ignore" }).exited;
    },
  };
}
export type Keys = ReturnType<typeof keychain>;
