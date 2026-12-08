// @ts-check
// Spend and per-visitor limits for the publisher-funded model proxy (ADR 0002).
//
// One global instance (idFromName("global")) owns every counter, so each check-and-write
// below runs without interleaving: a Durable Object handles one event at a time, and its
// storage calls keep the input gate closed until they finish.
//
// Money is integer micro-dollars (1 USD = 1,000,000). The Worker reserves a request's
// worst-case cost before calling the model and reconciles it with the reported usage
// afterwards. A reservation that is never reconciled (the Worker died mid-request) stays
// charged at worst case, which errs on the side of spending less.

/**
 * @typedef {{
 *   get: (key: string) => Promise<any>,
 *   put: (key: string, value: any) => Promise<void>,
 *   delete: (keys: string | string[]) => Promise<any>,
 *   list: (options: { prefix: string }) => Promise<Map<string, any>>,
 * }} BudgetStorage
 * @typedef {{ storage: BudgetStorage }} BudgetDurableObjectState
 * @typedef {{ dateUtc: string, reservedMicroDollars: number, visitorIpHash: string }} ReservationRecord
 * @typedef {{ dayKey: string, dayCount: number, daySpentMicroDollars: number, hourKey: string, hourCount: number }} VisitorCounters
 * @typedef {"daily_cap" | "total_cap" | "visitor_hourly_limit" | "visitor_daily_limit" | "visitor_daily_spend_limit"} LimitReason
 */

const MAX_KEYS_PER_STORAGE_DELETE = 128;

/**
 * Read a Worker var that must be a positive integer (TOML numbers arrive as numbers,
 * `--var` values as strings). Throws so a misconfigured Worker fails loudly.
 * @param {Record<string, unknown>} env
 * @param {string} variableName
 * @returns {number}
 */
export function readPositiveIntegerVar(env, variableName) {
  const rawValue = env[variableName];
  const parsedValue = typeof rawValue === "string" ? Number(rawValue.trim()) : rawValue;
  if (typeof parsedValue !== "number" || !Number.isSafeInteger(parsedValue) || parsedValue <= 0) {
    throw new Error(`Worker var ${variableName} must be a positive integer.`);
  }
  return parsedValue;
}

/**
 * @param {number} timestampMs
 */
export function utcDateKey(timestampMs) {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

/**
 * @param {number} timestampMs
 */
function utcHourKey(timestampMs) {
  return new Date(timestampMs).toISOString().slice(0, 13);
}

/**
 * @param {Record<string, unknown>} event
 */
function logStructured(event) {
  console.log(JSON.stringify(event));
}

/**
 * @param {unknown} body
 * @param {number} [status]
 */
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export class BudgetDurableObject {
  /**
   * @param {BudgetDurableObjectState} state
   * @param {Record<string, unknown>} env
   */
  constructor(state, env) {
    this.storage = state.storage;
    this.env = env;
  }

  readLimits() {
    return {
      dailyCapMicroDollars: readPositiveIntegerVar(this.env, "DAILY_SPEND_CAP_MICRODOLLARS"),
      totalCapMicroDollars: readPositiveIntegerVar(this.env, "TOTAL_SPEND_CAP_MICRODOLLARS"),
      perVisitorHourlyRequestLimit: readPositiveIntegerVar(this.env, "PER_VISITOR_HOURLY_REQUEST_LIMIT"),
      perVisitorDailyRequestLimit: readPositiveIntegerVar(this.env, "PER_VISITOR_DAILY_REQUEST_LIMIT"),
      perVisitorDailySpendCapMicroDollars: readPositiveIntegerVar(this.env, "PER_VISITOR_DAILY_SPEND_CAP_MICRODOLLARS"),
      spendAlertPercent: readPositiveIntegerVar(this.env, "SPEND_ALERT_PERCENT"),
    };
  }

  /**
   * @param {Request} request
   */
  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (request.method === "POST" && pathname === "/reserve") {
      return jsonResponse(await this.reserve(await request.json()));
    }
    if (request.method === "POST" && pathname === "/reconcile") {
      return jsonResponse(await this.reconcile(await request.json()));
    }
    if (request.method === "GET" && pathname === "/usage") {
      return jsonResponse(await this.readUsage());
    }
    return jsonResponse({ error: "not_found" }, 404);
  }

  /**
   * Visitor counters are one key per hashed IP. They only matter for today, so the first
   * request of a new UTC day deletes all of yesterday's.
   * @param {string} todayKey
   */
  async deleteVisitorCountersFromEarlierDays(todayKey) {
    if ((await this.storage.get("visitor_counters_day")) === todayKey) return;
    const staleKeys = [...(await this.storage.list({ prefix: "visitor:" })).keys()];
    for (let startIndex = 0; startIndex < staleKeys.length; startIndex += MAX_KEYS_PER_STORAGE_DELETE) {
      await this.storage.delete(staleKeys.slice(startIndex, startIndex + MAX_KEYS_PER_STORAGE_DELETE));
    }
    await this.storage.put("visitor_counters_day", todayKey);
  }

  /**
   * Check every cap and, if all pass, charge the worst case and count the request.
   *
   * Atomicity rule: between the first storage read and the last storage write, await ONLY
   * calls on this.storage. Any other await (fetch, a timer, another Durable Object) opens
   * the input gate, lets a concurrent reserve read the same counters, and breaks the caps.
   * @param {{ visitorIpHash: string, reservedMicroDollars: number }} reservationRequest
   * @returns {Promise<{ allowed: true, reservationId: string } | { allowed: false, reason: LimitReason, retryAfterSeconds: number | null }>}
   */
  async reserve({ visitorIpHash, reservedMicroDollars }) {
    if (typeof visitorIpHash !== "string" || !visitorIpHash) throw new Error("reserve needs visitorIpHash.");
    if (!Number.isSafeInteger(reservedMicroDollars) || reservedMicroDollars < 0) {
      throw new Error("reserve needs a non-negative integer reservedMicroDollars.");
    }
    const limits = this.readLimits();
    const nowMs = Date.now();
    const todayKey = utcDateKey(nowMs);
    const hourKey = utcHourKey(nowMs);
    const secondsUntilNextUtcDay = Math.ceil((Date.parse(`${todayKey}T00:00:00Z`) + 86_400_000 - nowMs) / 1000);
    const secondsUntilNextUtcHour = Math.ceil((Date.parse(`${hourKey}:00:00Z`) + 3_600_000 - nowMs) / 1000);

    await this.deleteVisitorCountersFromEarlierDays(todayKey);
    const todaySpentMicroDollars = (await this.storage.get(`day_spent:${todayKey}`)) ?? 0;
    const totalSpentMicroDollars = (await this.storage.get("total_spent")) ?? 0;
    const visitorCountersKey = `visitor:${visitorIpHash}`;
    /** @type {VisitorCounters | undefined} */
    const storedCounters = await this.storage.get(visitorCountersKey);
    const visitorDayCount = storedCounters?.dayKey === todayKey ? storedCounters.dayCount : 0;
    const visitorHourCount = storedCounters?.hourKey === hourKey ? storedCounters.hourCount : 0;
    const visitorDaySpentMicroDollars = storedCounters?.dayKey === todayKey ? (storedCounters.daySpentMicroDollars ?? 0) : 0;

    if (totalSpentMicroDollars + reservedMicroDollars > limits.totalCapMicroDollars) {
      // The total cap never resets on its own, so there is no time to retry after.
      return { allowed: false, reason: "total_cap", retryAfterSeconds: null };
    }
    if (todaySpentMicroDollars + reservedMicroDollars > limits.dailyCapMicroDollars) {
      return { allowed: false, reason: "daily_cap", retryAfterSeconds: secondsUntilNextUtcDay };
    }
    if (visitorDayCount >= limits.perVisitorDailyRequestLimit) {
      return { allowed: false, reason: "visitor_daily_limit", retryAfterSeconds: secondsUntilNextUtcDay };
    }
    if (visitorHourCount >= limits.perVisitorHourlyRequestLimit) {
      return { allowed: false, reason: "visitor_hourly_limit", retryAfterSeconds: secondsUntilNextUtcHour };
    }
    if (visitorDaySpentMicroDollars + reservedMicroDollars > limits.perVisitorDailySpendCapMicroDollars) {
      return { allowed: false, reason: "visitor_daily_spend_limit", retryAfterSeconds: secondsUntilNextUtcDay };
    }

    const reservationId = crypto.randomUUID();
    /** @type {ReservationRecord} */
    const reservationRecord = { dateUtc: todayKey, reservedMicroDollars, visitorIpHash };
    await this.storage.put(`reservation:${reservationId}`, reservationRecord);
    /** @type {VisitorCounters} */
    const updatedCounters = {
      dayKey: todayKey,
      dayCount: visitorDayCount + 1,
      daySpentMicroDollars: visitorDaySpentMicroDollars + reservedMicroDollars,
      hourKey,
      hourCount: visitorHourCount + 1,
    };
    await this.storage.put(visitorCountersKey, updatedCounters);
    await this.addSpend(todayKey, todaySpentMicroDollars, totalSpentMicroDollars, reservedMicroDollars, limits);
    return { allowed: true, reservationId };
  }

  /**
   * Replace a reservation with the real cost. `actualMicroDollars: null` means the usage is
   * unknown (timeout, abort, no usage in the reply), so the worst case stays charged.
   * @param {{ reservationId: string, actualMicroDollars: number | null }} reconcileRequest
   */
  async reconcile({ reservationId, actualMicroDollars }) {
    if (actualMicroDollars !== null && (!Number.isSafeInteger(actualMicroDollars) || actualMicroDollars < 0)) {
      throw new Error("reconcile needs a non-negative integer actualMicroDollars or null.");
    }
    const reservationKey = `reservation:${reservationId}`;
    /** @type {ReservationRecord | undefined} */
    const reservationRecord = await this.storage.get(reservationKey);
    if (!reservationRecord) return { reconciled: false };
    await this.storage.delete(reservationKey);
    if (actualMicroDollars === null) return { reconciled: true };

    const limits = this.readLimits();
    const daySpentKey = `day_spent:${reservationRecord.dateUtc}`;
    const daySpentMicroDollars = (await this.storage.get(daySpentKey)) ?? 0;
    const totalSpentMicroDollars = (await this.storage.get("total_spent")) ?? 0;
    const differenceMicroDollars = actualMicroDollars - reservationRecord.reservedMicroDollars;
    const visitorCountersKey = `visitor:${reservationRecord.visitorIpHash}`;
    /** @type {VisitorCounters | undefined} */
    const visitorCounters = await this.storage.get(visitorCountersKey);
    // Counters from an earlier day were reset, so only today's reservation adjusts them.
    if (visitorCounters?.dayKey === reservationRecord.dateUtc) {
      visitorCounters.daySpentMicroDollars = Math.max(0, (visitorCounters.daySpentMicroDollars ?? 0) + differenceMicroDollars);
      await this.storage.put(visitorCountersKey, visitorCounters);
    }
    await this.addSpend(reservationRecord.dateUtc, daySpentMicroDollars, totalSpentMicroDollars, differenceMicroDollars, limits);
    return { reconciled: true };
  }

  /**
   * @param {string} dateKey
   * @param {number} daySpentBefore
   * @param {number} totalSpentBefore
   * @param {number} differenceMicroDollars may be negative (a reconcile below the reservation)
   * @param {ReturnType<BudgetDurableObject["readLimits"]>} limits
   */
  async addSpend(dateKey, daySpentBefore, totalSpentBefore, differenceMicroDollars, limits) {
    const daySpentAfter = Math.max(0, daySpentBefore + differenceMicroDollars);
    const totalSpentAfter = Math.max(0, totalSpentBefore + differenceMicroDollars);
    await this.storage.put(`day_spent:${dateKey}`, daySpentAfter);
    await this.storage.put("total_spent", totalSpentAfter);
    await this.logSpendAlertOnce(`spend_alert_sent:daily:${dateKey}`, "daily", dateKey, daySpentAfter, limits.dailyCapMicroDollars, limits.spendAlertPercent);
    await this.logSpendAlertOnce("spend_alert_sent:total", "total", dateKey, totalSpentAfter, limits.totalCapMicroDollars, limits.spendAlertPercent);
  }

  /**
   * Log one `spend_alert` line the first time spend reaches the alert threshold.
   * @param {string} alertSentKey
   * @param {"daily" | "total"} capScope
   * @param {string} dateKey
   * @param {number} spentMicroDollars
   * @param {number} capMicroDollars
   * @param {number} spendAlertPercent
   */
  async logSpendAlertOnce(alertSentKey, capScope, dateKey, spentMicroDollars, capMicroDollars, spendAlertPercent) {
    if (spentMicroDollars * 100 < capMicroDollars * spendAlertPercent) return;
    if (await this.storage.get(alertSentKey)) return;
    await this.storage.put(alertSentKey, true);
    logStructured({
      event: "spend_alert",
      cap_scope: capScope,
      date_utc: dateKey,
      spent_microdollars: spentMicroDollars,
      cap_microdollars: capMicroDollars,
      alert_percent: spendAlertPercent,
    });
  }

  async readUsage() {
    const limits = this.readLimits();
    const todayKey = utcDateKey(Date.now());
    const todaySpentMicroDollars = (await this.storage.get(`day_spent:${todayKey}`)) ?? 0;
    const totalSpentMicroDollars = (await this.storage.get("total_spent")) ?? 0;
    return {
      date_utc: todayKey,
      today: { spent_microdollars: todaySpentMicroDollars, cap_microdollars: limits.dailyCapMicroDollars },
      total: { spent_microdollars: totalSpentMicroDollars, cap_microdollars: limits.totalCapMicroDollars },
      budget_available:
        todaySpentMicroDollars < limits.dailyCapMicroDollars && totalSpentMicroDollars < limits.totalCapMicroDollars,
    };
  }
}
