import { expect, test } from "bun:test";
import { isReadOnlyCommand } from "@/lib/codingReadOnlyCommand";

test("plain reading commands, piped or chained, are read-only", () => {
  for (const c of ["ls", "ls -la src", "cat a.txt | head -n 5", "grep -rn 'a|b' src", "rg --files src", "pwd && wc -l a", "git status", "git diff HEAD~1 -- src/a.ts", "git log --oneline -5", "git show HEAD:a", "find . -name '*.ts' -type f"]) expect([c, isReadOnlyCommand(c)]).toEqual([c, true]);
});
test("anything that could write, run or reach further is not", () => {
  for (const c of ["", "rm a", "ls > out", "cat a >> b", "ls; rm a", "ls & rm a", "echo $(rm a)", "cat `x`", "cat \"$HOME\"", "ls\nrm a", "ls || rm a", "ls | sh", "find . -delete", "find . -exec rm {} +", "find . -fprint out", "rg --pre=cat x", "rg -z x", "rg x *", "git diff --output=x", "git diff --ext-diff", "git -c core.pager=x log", "git config a b", "git branch -D x", "git checkout .", "PATH=. ls", "./ls", "sort -o a a", "sed -i s/a/b/ f", "xargs rm", "cat <(rm a)", "ls \\; rm a", "env", "sudo ls", "ls # '\nrm a #'", "ls # x", "git log -1 --outp=x", "git diff --ext-di", "git show --textc"]) expect([c, isReadOnlyCommand(c)]).toEqual([c, false]);
});
