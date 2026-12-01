import { enqueue, flush, peekQueue, pendingQueueCount, QUEUE_TYPES, removeQueuedById, setQueueSender, resetQueueForTests } from "../offlineQueue";

jest.mock("axios", () => ({ defaults: {}, get: jest.fn(), post: jest.fn() }));

beforeEach(async () => {
  await resetQueueForTests();
  Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
});

test("assigns monotonically increasing sequence numbers", async () => {
  const a = await enqueue("job_log", { n: 1 });
  const b = await enqueue("task_completion", { n: 2 });
  const c = await enqueue("parts_request", { n: 3 });
  expect(b.seq).toBeGreaterThan(a.seq);
  expect(c.seq).toBeGreaterThan(b.seq);
  expect(await pendingQueueCount()).toBe(3);
});

test("flushes in order and stops at the first transient failure", async () => {
  const seen = [];
  let fail = true;
  setQueueSender(async (item) => {
    if (item.payload.n === 2 && fail) throw new Error("Network Error");
    seen.push(item.payload.n);
  });
  await enqueue("job_log", { n: 1 });
  await enqueue("job_log", { n: 2 });
  await enqueue("job_log", { n: 3 });
  expect(await flush()).toBe(1);
  expect(seen).toEqual([1]);
  expect(await pendingQueueCount()).toBe(2);
  fail = false;
  expect(await flush()).toBe(2);
  expect(seen).toEqual([1, 2, 3]);
  expect(await pendingQueueCount()).toBe(0);
});

test("a permanently rejected row does not block later rows", async () => {
  setQueueSender(async (item) => { if (item.payload.n === 1) throw { response: { status: 422 } }; });
  await enqueue("job_log", { n: 1 });
  await enqueue("job_log", { n: 2 });
  expect(await flush()).toBe(1);
  expect((await peekQueue()).map((r) => r.failed)).toEqual([true]);
});

test("rejects unknown types", async () => {
  await expect(enqueue("bogus", {})).rejects.toThrow();
});

test("removes a matching pending job-log entry without disturbing other queue items", async () => {
  const row = await enqueue("job_log", { id: "row-1" });
  await enqueue("job_log", { id: "row-2" });
  expect(await removeQueuedById("job_log", "row-1")).toBe(1);
  expect((await peekQueue()).map((item) => item.payload.id)).toEqual(["row-2"]);
  expect(row.seq).toBeDefined();
});

test("routes job-log creation and deletion to the job-scoped API", () => {
  expect(QUEUE_TYPES.job_log({ id: "row-1", job_id: "job-1" })).toEqual({
    method: "post", url: "/job-log/rows", data: { id: "row-1", job_id: "job-1" },
  });
  expect(QUEUE_TYPES.job_log_delete({ id: "row-1", job_id: "job-1" })).toEqual({
    method: "delete", url: "/job-log/rows/row-1", params: { job_id: "job-1" },
  });
});
