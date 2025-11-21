# Invoice Validation Feature Spec

## Summary
Enable the MCP server to assist with parsing semi-handwritten supplier invoices using the model's vision, verify line-item calculations against canonical product pricing, and emit a structured JSON of products with validation flags.

## Goals
- Minimize data returned from DB for ~150 products (only id, name, cost).
- Allow the AI to match vision-extracted lines to products and verify totals.
- Return a per-line validation payload highlighting mismatches or missing products, plus an invoice-level status.

## Proposed Tools
1) **product_lookup**  
   - Purpose: Return lightweight product info for matching (id, name, cost) from `Products`.  
   - Input: Optional filters (e.g., name contains, supplierId).  
   - Output: Array of `{ id, name, cost }`. Hard-cap result size (e.g., 300) with no pagination. Use `supplierId` to fetch the full list for a supplier (via generic select or prior context).

2) **invoice_validate**  
   - Purpose: Given vision-extracted invoice lines and a matched product id (if any), recompute expected totals and flag discrepancies.  
   - Input: `{ lines: [{ productId?: string; productNameRead: string; qtyRead: number; totalRead: number; currency?: string }], outputPath?: string }`.  
   - Behavior:  
     - Fetch canonical cost for each `productId`; if missing, mark as unresolved.  
     - Compute `expectedTotal = qty * cost` (integer rupiah, no decimals).  
     - Zero tolerance: any non-zero delta is a mismatch.  
     - Flags: `productFound`, `totalMatches`, `delta`, `notes` (e.g., "product id missing", "price mismatch").  
     - Return per-line results and a summary (counts of matches/mismatches, unresolved).  
     - Persist JSON to `outputPath` (defaults to current folder, e.g., `invoice-validation.json`).

### Notes on Tool Design
- Tool names keep the existing naming style (no slashes).
- Validation logic uses zero tolerance; rounding not applied (integers).
- Keep outputs small and structured; avoid returning raw DB rows beyond the required fields.

## Expected Workflow (AI side)
1) Use the model's vision to read the invoice image → produce candidate lines `{ productNameRead, qtyRead, totalRead }`.
2) Call `product_lookup` (optionally with a fuzzy text filter or with `supplierId`) to get product id/name/cost reference data.
3) For each line, the AI matches to a product id (name similarity).  
4) Call `invoice_validate` with matched `productId` plus the read values (optionally include desired output path).  
5) Receive annotated results and use them to summarize/flag the invoice in chat or store JSON to disk.

## Open Questions / Assumptions
- Currency/rounding: integer rupiah, no decimals, no tax handling.
- Tolerance: zero; any delta is a mismatch.
- Schema details: `Products` table with columns `id`, `name`, `cost` (integer).
- Error handling: no pagination; hard-cap result size.
- Persistence: `invoice_validate` writes JSON to disk (current folder by default; optional user-supplied path).
