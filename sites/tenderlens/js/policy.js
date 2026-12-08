// @ts-check
/**
 * TenderLens default rating policy and the check of a user's settings against it.
 *
 * All values are integers: allowances, thresholds and VAT in basis points (1 bp = 0.01%),
 * the small-order cut-off in units. Setting names match `data/expected/*.json` `settings`.
 * Any setting that differs from the policy must carry a reason, because the check record
 * (and the fingerprint) states every change from the published rules.
 */

/**
 * @typedef {object} PolicyValues
 * @property {number} paymentDelayAllowanceBp Allowance for paying suppliers late (bp).
 * @property {number} handlingAllowanceBp Allowance for handling and admin (bp).
 * @property {number} smallOrderAllowanceBp Extra allowance for small orders (bp).
 * @property {number} smallOrderBelowQuantity A line with quantity below this gets the small-order allowance.
 * @property {number} significantlyAboveThresholdBp Above top × (1 + this) is "significantly above" (bp).
 * @property {number} vatBp VAT rate (bp).
 */

/**
 * @typedef {object} SettingChangeReason
 * @property {keyof PolicyValues} setting Name of the changed setting.
 * @property {string} reason Why the committee changed it (non-empty).
 */

/**
 * @typedef {PolicyValues & { changes?: SettingChangeReason[] }} Settings
 */

/**
 * @typedef {object} SettingChange
 * @property {keyof PolicyValues} setting
 * @property {number} policyValue
 * @property {number} settingValue
 * @property {string} reason
 */

/** @type {Readonly<PolicyValues>} */
export const DEFAULT_POLICY = Object.freeze({
  paymentDelayAllowanceBp: 1000,
  handlingAllowanceBp: 500,
  smallOrderAllowanceBp: 1000,
  smallOrderBelowQuantity: 20,
  significantlyAboveThresholdBp: 2500,
  vatBp: 1500,
});

/** Fixed order: the check record lists changes in this order. */
const POLICY_SETTING_NAMES = /** @type {(keyof PolicyValues)[]} */ (Object.keys(DEFAULT_POLICY));

/** @param {string} name */
function isPolicySettingName(name) {
  return /** @type {string[]} */ (POLICY_SETTING_NAMES).includes(name);
}

/**
 * @param {unknown} changes
 * @returns {Map<string, string>} reason by setting name
 */
function readChangeReasons(changes) {
  /** @type {Map<string, string>} */
  const reasonBySettingName = new Map();
  if (changes === undefined) return reasonBySettingName;
  if (!Array.isArray(changes)) {
    throw new Error("Settings changes must be a list of { setting, reason }.");
  }
  for (const change of changes) {
    const settingName = change?.setting;
    if (typeof settingName !== "string" || !isPolicySettingName(settingName)) {
      throw new Error(`Settings change names an unknown setting: ${JSON.stringify(settingName)}.`);
    }
    if (typeof change.reason === "string" && change.reason.trim() !== "") {
      reasonBySettingName.set(settingName, change.reason.trim());
    }
  }
  return reasonBySettingName;
}

/**
 * Validates settings and lists every value that differs from the default policy.
 * A changed value without a non-empty reason is an error; a reason for an unchanged
 * value is ignored (the user changed a value and then set it back). VAT is fixed by law,
 * so a different `vatBp` is an error even with a reason.
 *
 * @param {Settings} settings full settings: every policy value, plus optional `changes`
 * @returns {SettingChange[]} changes in policy order (empty when settings equal the policy)
 * @throws {Error} unknown or missing setting, non-integer value, or a change with no reason
 */
export function diffSettingsFromPolicy(settings) {
  if (settings === null || typeof settings !== "object") {
    throw new Error("Settings must be an object with every policy value.");
  }
  for (const key of Object.keys(settings)) {
    if (key !== "changes" && !isPolicySettingName(key)) {
      throw new Error(`Unknown setting "${key}".`);
    }
  }
  const reasonBySettingName = readChangeReasons(settings.changes);

  /** @type {SettingChange[]} */
  const settingChanges = [];
  for (const settingName of POLICY_SETTING_NAMES) {
    const settingValue = settings[settingName];
    if (typeof settingValue !== "number" || !Number.isSafeInteger(settingValue) || settingValue < 0) {
      throw new Error(`Setting "${settingName}" must be a whole number of 0 or more, got ${JSON.stringify(settingValue)}.`);
    }
    const policyValue = DEFAULT_POLICY[settingName];
    if (settingValue === policyValue) continue;
    if (settingName === "vatBp") {
      throw new Error(`VAT is fixed by law at ${policyValue} bp and can't be changed (got ${settingValue}).`);
    }
    const reason = reasonBySettingName.get(settingName);
    if (reason === undefined) {
      throw new Error(
        `Setting "${settingName}" was changed from ${policyValue} to ${settingValue} without a reason. Add a reason for the change.`,
      );
    }
    settingChanges.push({ setting: settingName, policyValue, settingValue, reason });
  }
  return settingChanges;
}
