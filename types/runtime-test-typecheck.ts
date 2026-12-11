import test, {
  describe,
  getTestContext,
  it,
  mock,
  type TestContext,
} from "node:test";

describe("suite", (context) => {
  context.diagnostic(context.name);
  const current: TestContext | undefined = getTestContext();
  const currentFromDefault: TestContext | undefined = test.getTestContext();
  void current;
  void currentFromDefault;
  it("item", async (t: TestContext) => {
    t.plan(3, { wait: 20 });
    t.before((child) => child.diagnostic("setup"));
    const receiver = {
      add(this: { offset: number }, operand: number) {
        return this.offset + operand;
      },
      offset: 2,
    };
    const add = t.mock.method(receiver, "add", function (operand) {
      return this.offset - operand;
    });
    const result: number = add.call(receiver, 4);
    const arg: number = add.mock.calls[0]?.arguments[0] ?? 0;
    t.assert.strictEqual(result, -2);
    t.assert.lastCalledWith(add, arg);
    await t.test("child", { signal: t.signal, timeout: 100 }, (child) => {
      child.todo("pending");
    });
    // @ts-expect-error mock retains the original parameter type
    add.call(receiver, "4");
    // @ts-expect-error the tracker can only spy on methods
    t.mock.method(receiver, "offset");
  });
});

const flag = mock.fn((value: string) => value.length, { times: 2 });
const count: number = flag("yes");
test.skip("skipped", { skip: "example" }, (_t, done) => done());
void count;
