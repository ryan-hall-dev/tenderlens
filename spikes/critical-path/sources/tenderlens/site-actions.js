// TenderLens spike site actions (local-only). get_supplier_request is a read;
// export_files is irreversible, so the runtime calls engine.onActionConfirm first.
import { EXPORT_FILE_NAMES, exportFiles } from "./js/export-files.js";
import { expectedRequestText, includedSuppliers } from "./js/page-state.js";

export function registerActions(actions) {
  actions.register({
    name: "get_supplier_request",
    description: "Read the exact TENDERLENS-QUOTE/1 request text to send to each market supplier, and which suppliers to ask (with their tool names and links). Changes nothing. Call it once at the start of a price check.",
    effect: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: () => ({
      request_text: expectedRequestText(),
      suppliers: includedSuppliers().map((supplier) => ({ name: supplier.name, tool: supplier.networkName, link: supplier.origin })),
    }),
  });
  actions.register({
    name: "export_files",
    description: "Download report files to the visitor's computer. The browser asks the visitor to approve first.",
    effect: "irreversible",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["file_names"],
      properties: {
        file_names: { type: "array", minItems: 1, maxItems: EXPORT_FILE_NAMES.length, items: { type: "string", enum: EXPORT_FILE_NAMES } },
      },
    },
    execute: ({ file_names: fileNames }) => exportFiles(fileNames),
  });
}
