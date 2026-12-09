// @ts-check
/**
 * Screen 0 "First visit (empty)" (DESIGN.md screen 0, docs/design/screens/FirstVisit.dc.html):
 * the "Try it with a sample bid" card, "Before you start" checklist, tender details form,
 * pricing schedule upload with the template preview, collapsed allowances and market
 * suppliers, and the gated start button.
 */

import {
  ALLOWANCE_FIELDS,
  bringStartButtonIntoView,
  commitDraftsToStore,
  createScheduleUploadControls,
  createStartPanel,
  createStepSection,
  createWhatHappensAside,
  loadSampleBid,
  PRIVACY_COPY,
  TEMPLATE_FILE_PATH,
} from "./check.js";
import { createElement, createIcon, formatPercentFromBasisPoints } from "./shell.js";

/** @typedef {import("./shell.js").UiContext} UiContext */
/** @typedef {import("./shell.js").ViewUpdater} ViewUpdater */
/** @typedef {import("./shell.js").TenderDraft} TenderDraft */

/** @type {ReadonlyArray<{key: keyof TenderDraft, label: string, required: boolean, placeholder: string, help?: string, isNumber?: boolean}>} */
const TENDER_FIELDS = [
  {
    key: "tenderNumber",
    label: "Tender number",
    required: true,
    placeholder: "e.g. ABC/SCM/2026/012",
    help: "Shown on the report only. Never sent to market suppliers.",
    isNumber: true,
  },
  { key: "municipality", label: "Municipality or department", required: false, placeholder: "e.g. Your local municipality" },
  {
    key: "deliveryTown",
    label: "Delivery town",
    required: true,
    placeholder: "e.g. the town in the specification",
    help: "Market suppliers quote their delivery charge to this town.",
  },
  { key: "bidderName", label: "Bidder name", required: true, placeholder: "As on the bid", help: "Shown on the report only. Never sent to market suppliers." },
];

/** Example rows for the template preview (fictional values, prices blank as issued). */
const TEMPLATE_PREVIEW_DETAILS = [
  ["tender_number", "ABC/SCM/2026/012"],
  ["bidder_name", "Example Supplies (Pty) Ltd"],
  ["delivery_town", "Exampleton"],
];
const TEMPLATE_PREVIEW_LINES = [
  ["1", "Bucket, plastic, 10 L, with handle", "120", "each", ""],
  ["2", "Mop, cotton, 400 g, with handle", "80", "each", ""],
];
const TEMPLATE_COLUMNS = ["line", "description", "quantity", "unit", "unit_price_incl_vat"];

/**
 * @param {HTMLElement} container `#view-first-visit`
 * @param {UiContext} context
 * @returns {ViewUpdater}
 */
export function mountFirstVisitView(container, context) {
  const { ui, showView } = context;

  const sampleBidButton = createElement("button", {
    className: "button button--primary button--large",
    text: "Try it with a sample bid",
    attributes: { type: "button", id: "first-visit-sample-bid-button", "aria-describedby": "first-visit-sample-bid-help" },
    listeners: {
      click: async () => {
        showView("check");
        if (await loadSampleBid(context, "bid-b")) bringStartButtonIntoView("check-start-button");
      },
    },
  });
  const sampleBidCard = createElement("section", { className: "card sample-start", attributes: { "aria-labelledby": "first-visit-sample-heading" } }, [
    createElement("div", { className: "sample-start__text" }, [
      createElement("h2", { className: "card__title", text: "First time here?", attributes: { id: "first-visit-sample-heading" } }),
      createElement("p", {
        className: "card__text",
        text: "Try a sample bid with fictional data. It takes about a minute. To check a real bid, fill in the steps below.",
        attributes: { id: "first-visit-sample-bid-help" },
      }),
    ]),
    sampleBidButton,
  ]);
  const beforeYouStart = createElement("section", { className: "card card--info", attributes: { "aria-labelledby": "first-visit-before-heading" } }, [
    createElement("h2", { className: "card__title", text: "Before you start, have these from the bid documents", attributes: { id: "first-visit-before-heading" } }),
    createElement("ol", { className: "need-list" }, [
      createElement("li", {}, [createElement("span", {}, [createElement("strong", { text: "Tender number" }), " and the delivery town from the specification"])]),
      createElement("li", {}, [createElement("span", {}, ["The ", createElement("strong", { text: "bidder's name" })])]),
      createElement("li", {}, [
        createElement("span", {}, ["The bidder's ", createElement("strong", { text: "pricing schedule file" }), ", the electronic copy submitted with the bid"]),
      ]),
    ]),
    createElement("p", { className: "card__text" }, [
      "Issuing a new tender? ",
      createElement("a", { className: "link-strong", text: "Get the pricing schedule template", attributes: { href: TEMPLATE_FILE_PATH, download: "pricing_schedule_template.csv" } }),
      " for your tender documents, so bidders' prices can be uploaded directly.",
    ]),
  ]);

  /** @type {Map<keyof TenderDraft, HTMLInputElement>} */
  const tenderInputs = new Map();
  const tenderGrid = createElement(
    "div",
    { className: "form-grid" },
    TENDER_FIELDS.map((field) => {
      const inputId = `first-visit-${field.key}`;
      const input = /** @type {HTMLInputElement} */ (
        createElement("input", {
          className: field.isNumber ? "text-input num" : "text-input",
          attributes: {
            id: inputId,
            type: "text",
            placeholder: field.placeholder,
            autocomplete: "off",
            required: field.required,
            "aria-describedby": field.help ? `${inputId}-help` : undefined,
          },
          listeners: {
            input: () => {
              const uiState = ui.get();
              ui.update({ tenderDraft: { ...uiState.tenderDraft, [field.key]: input.value } });
            },
            change: () => commitDraftsToStore(context),
          },
        })
      );
      tenderInputs.set(field.key, input);
      return createElement("div", { className: "form-field" }, [
        createElement("label", { className: "field-label", attributes: { for: inputId } }, [
          field.label,
          field.required ? " " : "",
          field.required ? createElement("span", { className: "required-mark", text: "*", attributes: { "aria-hidden": "true" } }) : null,
        ]),
        input,
        field.help ? createElement("p", { className: "field-help", text: field.help, attributes: { id: `${inputId}-help` } }) : null,
      ]);
    }),
  );
  const stepTender = createStepSection({ stepNumber: 1, headingId: "first-visit-step-1-heading", headingText: "Tender details" }, [tenderGrid]);

  const upload = createScheduleUploadControls(context, "first-visit", { labelText: "Upload the bidder's pricing schedule (CSV)" });
  const stepSchedule = createStepSection({ stepNumber: 2, headingId: "first-visit-step-2-heading", headingText: "Bidder's pricing schedule" }, [
    createElement("div", { className: "schedule-row" }, [
      createElement("div", { className: "upload" }, [
        createIcon("upload", 28),
        upload.label,
        upload.fileInput,
        createElement("p", { className: "field-help", text: PRIVACY_COPY }),
        upload.loadedStatus,
        upload.signedLabel,
      ]),
      createTemplatePreview(),
    ]),
    upload.errors,
  ]);

  const allowanceSummary = createElement("p", { className: "step__summary" });
  const stepAllowances = createStepSection(
    {
      stepNumber: 3,
      headingId: "first-visit-step-3-heading",
      headingText: "Fair-range allowances",
      compact: true,
      headingExtra: createElement("button", {
        className: "link-button link-button--strong",
        text: "Change (printed on report)",
        attributes: { type: "button" },
        listeners: { click: () => goToCheckStep(showView, "check-step-3-heading") },
      }),
    },
    [allowanceSummary],
  );

  const supplierSummary = createElement("p", { className: "step__summary" });
  const stepSuppliers = createStepSection(
    {
      stepNumber: 4,
      headingId: "first-visit-step-4-heading",
      headingText: "Market suppliers",
      compact: true,
      headingExtra: createElement("button", {
        className: "link-button link-button--strong",
        text: "Review list",
        attributes: { type: "button" },
        listeners: { click: () => goToCheckStep(showView, "check-step-4-heading") },
      }),
    },
    [supplierSummary],
  );

  const startPanel = createStartPanel(context, "first-visit");

  container.replaceChildren(
    createElement("div", { className: "page-columns" }, [
      createElement("div", { className: "page-columns__main" }, [
        createElement("div", { className: "page-intro" }, [
          createElement("h1", { className: "page-title", text: "Is every line priced fairly?" }),
          createElement("p", { className: "page-lead", text: "Check a bid's unit prices against market suppliers before the committee decides." }),
        ]),
        sampleBidCard,
        beforeYouStart,
        stepTender,
        stepSchedule,
        stepAllowances,
        stepSuppliers,
        createElement("div", { className: "card" }, [startPanel.element]),
      ]),
      createWhatHappensAside(),
    ]),
  );

  return (state, uiState) => {
    for (const [key, input] of tenderInputs) {
      const draftValue = uiState.tenderDraft[key];
      if (document.activeElement !== input && input.value !== draftValue) input.value = draftValue;
    }
    upload.update(state, uiState);

    const settingsAtPolicy = state.settings.changes.length === 0;
    const allowanceText = ALLOWANCE_FIELDS.map(({ field }) => formatPercentFromBasisPoints(state.settings[field]));
    allowanceSummary.textContent = `${settingsAtPolicy ? "Policy defaults" : "Changed from policy"}: payment delay ${allowanceText[0]}% · handling ${allowanceText[1]}% · small orders +${allowanceText[2]}% · significant from ${allowanceText[3]}%`;

    const includedNames = state.suppliers.filter((supplier) => supplier.included).map((supplier) => supplier.name);
    supplierSummary.textContent =
      state.suppliers.length === 0
        ? "Loading the approved market supplier sites…"
        : `${includedNames.length} approved market supplier sites will be asked: ${includedNames.join(", ")}`;
    startPanel.update(state, uiState);
  };
}

/**
 * @param {UiContext['showView']} showView
 * @param {string} headingId
 */
function goToCheckStep(showView, headingId) {
  showView("check", { moveFocus: false });
  const heading = document.getElementById(headingId);
  heading?.focus();
  heading?.scrollIntoView({ block: "start" });
}

/** "Pricing schedule template, for your tender documents" with an example table. */
function createTemplatePreview() {
  const rows = [
    ...TEMPLATE_PREVIEW_DETAILS.map(([key, value]) =>
      createElement("tr", { className: "template-preview__detail" }, [
        createElement("th", { text: key, attributes: { scope: "row" } }),
        createElement("td", { text: value, attributes: { colspan: "4" } }),
      ]),
    ),
    createElement(
      "tr",
      { className: "template-preview__header" },
      TEMPLATE_COLUMNS.map((column) => createElement("th", { text: column, attributes: { scope: "col" } })),
    ),
    ...TEMPLATE_PREVIEW_LINES.map((cells) => createElement("tr", {}, cells.map((cell) => createElement("td", { text: cell })))),
  ];
  return createElement("div", { className: "template-preview" }, [
    createElement("div", { className: "template-preview__header-row" }, [
      createElement("p", { className: "template-preview__title", text: "Pricing schedule template, for your tender documents" }),
      createElement("a", { className: "button button--secondary", text: "Download template", attributes: { href: TEMPLATE_FILE_PATH, download: "pricing_schedule_template.csv" } }),
    ]),
    createElement("div", { className: "table-scroll", attributes: { role: "region", "aria-label": "Template example", tabindex: "0" } }, [
      createElement("table", { className: "template-preview__table num" }, [
        createElement("caption", { className: "visually-hidden", text: "Example of the pricing schedule template with fictional details" }),
        createElement("tbody", {}, rows),
      ]),
    ]),
    createElement("p", {
      className: "field-help template-preview__note",
      text: "Put this in your tender documents with the items and quantities filled in and the price column blank. Bidders return it with their prices (per unit, VAT included, delivered) alongside the signed paper copy. The details at the top fill in step 1. No electronic copy? Copy the lines from the signed schedule into the template.",
    }),
  ]);
}
