import test, {
  assert as testAssert,
  describe,
  expectFailure,
  getTestContext,
  it,
  mock,
  type SuiteContext,
  type TestContext,
} from "node:test";

testAssert.register("customCheck", (value: unknown) => {
  if (!value) throw new Error("not truthy");
});
test.assert.register("customCheck2", () => {});

describe("suite", (context: SuiteContext) => {
  context.diagnostic(context.name);
  const suiteFullName: string = context.fullName;
  const suiteFilePath: string | undefined = context.filePath;
  const suitePassed: boolean = context.passed;
  const suiteAttempt: number = context.attempt;
  void suiteFullName;
  void suiteFilePath;
  void suitePassed;
  void suiteAttempt;
  // @ts-expect-error SuiteContext does not expose TestContext.waitFor
  context.waitFor(() => true);
  // @ts-expect-error SuiteContext does not expose TestContext.mock
  context.mock.reset();
  const current: TestContext | undefined = getTestContext();
  const currentFromDefault: TestContext | undefined = test.getTestContext();
  void current;
  void currentFromDefault;
  it("item", async (t: TestContext) => {
    const fullName: string = t.fullName;
    const filePath: string | undefined = t.filePath;
    const passed: boolean = t.passed;
    const err: unknown = t.error;
    const attempt: number = t.attempt;
    const waited: number = await t.waitFor(() => 42, {
      interval: 10,
      timeout: 100,
    });
    void fullName;
    void filePath;
    void passed;
    void err;
    void attempt;
    void waited;
    t.plan(3, { wait: 20 });
    t.before((child) => child.diagnostic("setup"));
    const receiver = {
      add(this: { offset: number }, operand: number) {
        return this.offset + operand;
      },
      offset: 2,
      get doubled(): number {
        return this.offset * 2;
      },
      set doubled(value: number) {
        this.offset = value / 2;
      },
    };
    const add = t.mock.method(receiver, "add", function (operand) {
      return this.offset - operand;
    });
    const getterMock = t.mock.getter(receiver, "doubled", function () {
      return this.offset * 3;
    });
    const setterMock = t.mock.setter(receiver, "doubled", function (value) {
      this.offset = value;
    });
    const methodGetterMock = t.mock.method(
      receiver,
      "doubled",
      function () {
        return 1;
      },
      { getter: true },
    );
    const methodSetterMock = t.mock.method(receiver, "doubled", {
      setter: true,
    });
    const propMock = t.mock.property(receiver, "offset", 10);
    const propCount: number = propMock.mock.accessCount();
    const propVal: number | undefined = propMock.mock.accesses[0]?.value;
    propMock.mock.mockImplementation(20);
    propMock.mock.mockImplementationOnce(30);
    propMock.mock.resetAccesses();
    propMock.mock.restore();
    getterMock.mock.restore();
    setterMock.mock.restore();
    methodGetterMock.mock.restore();
    methodSetterMock.mock.restore();
    void propCount;
    void propVal;
    const result: number = add.call(receiver, 4);
    const arg: number = add.mock.calls[0]?.arguments[0] ?? 0;
    t.assert.strictEqual(result, -2);
    t.assert.lastCalledWith(add, arg);
    t.runOnly(true);
    t.runOnly(false);
    await t.test(
      "child",
      { signal: t.signal, timeout: 100, plan: 1 },
      (child) => {
        child.todo("pending");
      },
    );
    // @ts-expect-error mock retains the original parameter type
    add.call(receiver, "4");
    // @ts-expect-error the tracker can only spy on methods
    t.mock.method(receiver, "offset");
  });
});

const flag = mock.fn((value: string) => value.length, { times: 2 });
const count: number = flag("yes");
test.skip("skipped", { skip: "example" }, (_t, done) => done());
test.expectFailure("expected-fail", () => {
  throw new Error("boom");
});
it.expectFailure(
  "expected-fail-match",
  { expectFailure: { label: "known", match: /boom/ } },
  () => {
    throw new Error("boom");
  },
);
expectFailure("expected-fail-named", () => {
  throw new Error("boom");
});
describe.expectFailure("expected-fail-suite", () => {
  it("inner", () => {
    throw new Error("boom");
  });
});
void count;
