// Which commands count as removing files: the delete word has to be the command being run, not a word it merely mentions.
import { describe, expect, test } from "bun:test";
import { deletesFiles } from "@/lib/codingApprovalChange";

describe("a command that removes files", () => {
  test.each([
    "rm -rf build", "/bin/rm a", "\\rm a", "'rm' a", "make && rm a", "ls; rmdir d", "cat a | xargs -0 rm", "echo \"$(rm a)\"", "echo `rm a`", "(rm a)",
    "sudo -u root rm a", "FOO=1 rm a", "env FOO=1 rm a", "timeout 5 rm a", "for f in *; do rm \"$f\"; done", "if true; then unlink a; fi", "{ shred a; }",
    "bash -c 'rm -rf build'", "sh -lc \"cd x && rm a\"", "eval \"rm a\"", "ssh host.example.com rm a", "find . -name x -delete", "find . -exec rm {} \\;",
    "git commit -m \"$(rm a)\"", "echo \"$(date) x\"; rm a", "git clean -fdx", "git -C sub clean -f", "git rm a.txt", "ls\nrm a", ">log rm a",
  ])("guards %j", (command) => expect(deletesFiles(command)).toBe(true));
  test("many substitutions are read once, not once for each one before them", () => expect(deletesFiles("echo $(date) ".repeat(5000) + "; rm a")).toBe(true));
  test.each([
    "npm rm left-pad", "bun rm left-pad", "docker rm box", "git commit -m \"rm x\"", "git commit -m 'drop; rm -rf x'", "git log --grep clean", "echo rm -rf /",
    "grep -r \"rm \" src", "ls clean", "echo \"$(date); rm a\"", "make clean", "npm run clean", "cat rm", "git checkout clean",
  ])("lets %j be shown as an ordinary command", (command) => expect(deletesFiles(command)).toBe(false));
});
