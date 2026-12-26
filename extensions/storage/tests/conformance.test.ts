/* oxlint-disable eslint/max-classes-per-file -- each broken provider is a class of its own */
import { describe, expect, test } from "bun:test";
import { storeConformance } from "../src/conformance.ts";
import { StoreError } from "../src/provider.ts";
import type { ByteRange } from "../src/provider.ts";
import { MemoryBackend } from "./memory-provider.ts";

for (const options of [{ pageSize: 2 }, { digests: true, walks: true }]) {
  describe(`the in-memory provider conforms (${JSON.stringify(options)})`, () => {
    for (const check of storeConformance(() => Promise.resolve(new MemoryBackend(options)))) {
      test(check.name, check.run);
    }
  });
}

/* The suite is what holds every provider to the contract, so a check that cannot fail is a hole in
   all of them: each broken provider below must be caught. */
describe("the suite catches a provider that", () => {
  const failures = async (backend: () => MemoryBackend) => {
    const failed: string[] = [];
    for (const check of storeConformance(() => Promise.resolve(backend()))) {
      await check.run().catch((error: Error) => failed.push(error.message));
    }
    return failed;
  };

  test("drops all but the first page", async () => {
    class FirstPage extends MemoryBackend {
      override async list(dir: string) {
        const { entries } = await super.list(dir);
        return { entries };
      }
    }
    expect(await failures(() => new FirstPage({ pageSize: 2 }))).toEqual(["listed 2 of 3 files"]);
  });

  test("answers one page for ever", async () => {
    class Stuck extends MemoryBackend {
      override async list(dir: string) {
        return { ...(await super.list(dir)), cursor: "again" };
      }
    }
    const [first] = await failures(() => new Stuck());
    expect(first).toBe('list repeated the cursor "again"');
  });

  test("ignores ifAbsent", async () => {
    class Overwrites extends MemoryBackend {
      override async write(path: string, body: Blob) {
        return await super.write(path, body, {});
      }
    }
    expect(await failures(() => new Overwrites())).toEqual([
      'expected a StoreError "exists", got undefined',
    ]);
  });

  test("reports a missing file as an outage", async () => {
    class Vague extends MemoryBackend {
      override async read(path: string, range?: ByteRange) {
        try {
          return await super.read(path, range);
        } catch {
          throw new StoreError("unavailable", "something went wrong");
        }
      }
    }
    expect(await failures(() => new Vague())).toEqual([
      'expected "not-found", got "unavailable": something went wrong',
    ]);
  });

  test("a connection that cannot move files skips that check", async () => {
    const noMove = () => {
      const backend = new MemoryBackend();
      backend.capabilities = () => Promise.resolve({ copy: false, move: false, write: true });
      backend.move = () => Promise.reject(new Error("not called"));
      return backend;
    };
    expect(await failures(noMove)).toEqual([]);
  });
});
