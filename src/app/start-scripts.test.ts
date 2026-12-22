import { describe, expect, it } from "vitest";
import packageJson from "../../package.json";

describe("package.json scripts", () => {
  it("bind every Next.js server to 127.0.0.1 (R13)", () => {
    const servers = Object.entries(packageJson.scripts).filter(([, command]) =>
      /\bnext (?:dev|start)\b/.test(command),
    );
    expect(servers.map(([name]) => name).sort()).toEqual(["dev", "start"]);
    for (const [, command] of servers) {
      expect(command).toMatch(/ -H 127\.0\.0\.1(?:\s|$)/);
    }
  });
});
