function parseCssPixel(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isTransparent(color: string): boolean {
  return color === "transparent" || (color.startsWith("rgba(") && color.endsWith(", 0)"));
}

function tableBackground(table: HTMLTableElement): string {
  for (let element: Element | null = table; element !== null; element = element.parentElement) {
    const color = getComputedStyle(element).backgroundColor;
    if (!isTransparent(color)) return color;
  }
  return "#fff";
}

function wrapText(context: CanvasRenderingContext2D, value: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r\n?|\n/u)) {
    let line = "";
    for (const word of paragraph.split(/(\s+)/u)) {
      if (word === "") continue;
      if (line && context.measureText(line + word).width > maxWidth) {
        lines.push(line.trimEnd());
        line = word.trimStart();
      } else {
        line += word;
      }
      if (context.measureText(line).width <= maxWidth) continue;
      let fragment = "";
      for (const character of line) {
        if (fragment && context.measureText(fragment + character).width > maxWidth) {
          lines.push(fragment);
          fragment = character;
        } else {
          fragment += character;
        }
      }
      line = fragment;
    }
    lines.push(line.trimEnd());
  }
  return lines.length > 0 ? lines : [""];
}

type BorderSide = "top" | "right" | "bottom" | "left";
const TABLE_BORDER_PROPERTIES: Record<
  BorderSide,
  {
    readonly width: "borderTopWidth" | "borderRightWidth" | "borderBottomWidth" | "borderLeftWidth";
    readonly style: "borderTopStyle" | "borderRightStyle" | "borderBottomStyle" | "borderLeftStyle";
    readonly color: "borderTopColor" | "borderRightColor" | "borderBottomColor" | "borderLeftColor";
  }
> = {
  top: { width: "borderTopWidth", style: "borderTopStyle", color: "borderTopColor" },
  right: { width: "borderRightWidth", style: "borderRightStyle", color: "borderRightColor" },
  bottom: { width: "borderBottomWidth", style: "borderBottomStyle", color: "borderBottomColor" },
  left: { width: "borderLeftWidth", style: "borderLeftStyle", color: "borderLeftColor" },
};

function drawCellBorder(
  context: CanvasRenderingContext2D,
  cell: HTMLTableCellElement,
  bounds: DOMRect,
  tableBounds: DOMRect,
  side: BorderSide,
): void {
  const style = getComputedStyle(cell);
  const properties = TABLE_BORDER_PROPERTIES[side];
  const width = parseCssPixel(style[properties.width]);
  if (width <= 0 || style[properties.style] === "none") return;
  const x = bounds.left - tableBounds.left;
  const y = bounds.top - tableBounds.top;
  context.beginPath();
  context.strokeStyle = style[properties.color];
  context.lineWidth = width;
  context.setLineDash(style[properties.style] === "dashed" ? [3, 2] : []);
  if (side === "top") {
    context.moveTo(x, y + width / 2);
    context.lineTo(x + bounds.width, y + width / 2);
  } else if (side === "right") {
    context.moveTo(x + bounds.width - width / 2, y);
    context.lineTo(x + bounds.width - width / 2, y + bounds.height);
  } else if (side === "bottom") {
    context.moveTo(x, y + bounds.height - width / 2);
    context.lineTo(x + bounds.width, y + bounds.height - width / 2);
  } else {
    context.moveTo(x + width / 2, y);
    context.lineTo(x + width / 2, y + bounds.height);
  }
  context.stroke();
}

function drawCellText(
  context: CanvasRenderingContext2D,
  cell: HTMLTableCellElement,
  bounds: DOMRect,
  tableBounds: DOMRect,
): void {
  const style = getComputedStyle(cell);
  const fontSize = parseCssPixel(style.fontSize) || 14;
  const paddingLeft = parseCssPixel(style.paddingLeft);
  const paddingRight = parseCssPixel(style.paddingRight);
  const paddingTop = parseCssPixel(style.paddingTop);
  const paddingBottom = parseCssPixel(style.paddingBottom);
  const maxWidth = Math.max(0, bounds.width - paddingLeft - paddingRight - 2);
  if (maxWidth === 0) return;
  context.font =
    style.font || `${style.fontStyle} ${style.fontWeight} ${fontSize}px ${style.fontFamily}`;
  context.fillStyle = style.color;
  context.textAlign =
    style.textAlign === "center" ? "center" : style.textAlign === "right" ? "right" : "left";
  context.direction = style.direction === "rtl" ? "rtl" : "ltr";
  context.textBaseline = "top";
  const text = cell.innerText || cell.textContent || "";
  const lines = wrapText(context, text, maxWidth);
  const lineHeight = parseCssPixel(style.lineHeight) || fontSize * 1.35;
  const contentHeight = lines.length * lineHeight;
  const innerHeight = Math.max(0, bounds.height - paddingTop - paddingBottom);
  const verticalOffset =
    style.verticalAlign === "middle"
      ? Math.max(0, (innerHeight - contentHeight) / 2)
      : style.verticalAlign === "bottom"
        ? Math.max(0, innerHeight - contentHeight)
        : 0;
  const x =
    bounds.left -
    tableBounds.left +
    (style.textAlign === "center"
      ? bounds.width / 2
      : style.textAlign === "right"
        ? bounds.width - paddingRight
        : paddingLeft);
  let y = bounds.top - tableBounds.top + paddingTop + verticalOffset;
  for (const line of lines) {
    context.fillText(line, x, y, maxWidth);
    y += lineHeight;
  }
}

/** Renders a visible Markdown table to a PNG blob for clipboard image flavor. */
export async function renderTablePng(table: HTMLTableElement): Promise<Blob> {
  const bounds = table.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) {
    throw new Error("The table has no visible size.");
  }
  const scale = Math.min(
    window.devicePixelRatio || 1,
    2,
    8192 / bounds.width,
    8192 / bounds.height,
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(bounds.width * scale));
  canvas.height = Math.max(1, Math.ceil(bounds.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable.");
  context.scale(scale, scale);
  context.fillStyle = tableBackground(table);
  context.fillRect(0, 0, bounds.width, bounds.height);

  for (const row of table.rows) {
    for (const cell of row.cells) {
      const cellBounds = cell.getBoundingClientRect();
      const x = cellBounds.left - bounds.left;
      const y = cellBounds.top - bounds.top;
      const style = getComputedStyle(cell);
      if (!isTransparent(style.backgroundColor)) {
        context.fillStyle = style.backgroundColor;
        context.fillRect(x, y, cellBounds.width, cellBounds.height);
      }
      drawCellText(context, cell, cellBounds, bounds);
      drawCellBorder(context, cell, cellBounds, bounds, "top");
      drawCellBorder(context, cell, cellBounds, bounds, "right");
      drawCellBorder(context, cell, cellBounds, bounds, "bottom");
      drawCellBorder(context, cell, cellBounds, bounds, "left");
    }
  }

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("The table image could not be created.");
  return blob;
}
