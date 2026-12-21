import { expect, test } from "bun:test";
import { isGateCommand } from "../scripts/bench/liveHubQuiet";

test("real gates match", () => {
  for (const command of [
    "bun test ./tests/a.test.ts",
    "bun test --timeout 20000 ./tests/a.test.ts",
    "/opt/homebrew/bin/bun test",
    "bash scripts/check.sh --pre",
    "bun x vite build",
    "node /x/node_modules/.bin/vite build",
    "/bin/zsh -c source /tmp/snap.sh && cd /w/home && bash scripts/check.sh --checked",
    "/bin/zsh -c cd /w/home/backend && perl -e 'alarm 600; exec @ARGV' bun test ./tests",
  ]) expect([command, isGateCommand(command)]).toEqual([command, true]);
});
test("a command that only mentions a gate does not match", () => {
  for (const command of [
    "/bin/zsh -c cat > brief.md <<'EOF'\nRun `cd backend && bun test` and bash scripts/check.sh --pre.\nEOF\ncodex exec run",
    "codex exec --sandbox workspace-write # Voice\n\n## Done\n`bash scripts/check.sh --pre` passes and `cd backend && bun test` passes.",
    "claude -p Please run bun test before you finish",
    "grep -rn bun test src",
  ]) expect([command, isGateCommand(command)]).toEqual([command, false]);
});
