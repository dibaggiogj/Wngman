import type { HomeBoardFormatProfile } from "@entities/loto-config/home-formats";
import {
  deleteHomeBoardFormat,
  getAllHomeBoardFormats,
  renameHomeBoardFormat
} from "@entities/loto-config/store";
import { shareHomeFormatViaQrOrFile } from "@features/qr-sync/qr-modals";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";

function openRenameHomeFormatModal(
  fmt: HomeBoardFormatProfile,
  onDone: () => void
): void {
  openCustomModal({
    title: "RENAME HOME BOARD FORMAT",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const grp = document.createElement("div");
      grp.className = "field-group";
      const lbl = document.createElement("label");
      lbl.textContent = "FORMAT NAME";
      const inp = document.createElement("input");
      inp.type = "text";
      inp.maxLength = 44;
      inp.value = fmt.name;
      grp.append(lbl, inp);

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE NAME";
      saveBtn.addEventListener("click", () => {
        const next = inp.value.trim();
        if (!next) {
          showToast("ENTER A FORMAT NAME", "error");
          return;
        }
        void renameHomeBoardFormat(fmt.id, next).then((updated) => {
          if (updated) {
            handle.close();
            showToast(`RENAMED TO ${updated.name}`, "success");
            onDone();
          }
        });
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(grp, actions);
      setTimeout(() => inp.focus(), 30);
    }
  });
}

export function buildHomeFormatsSectionCard(onRerender: () => void): HTMLElement {
  const card = document.createElement("div");
  card.className = "card";

  const headRow = document.createElement("div");
  headRow.className = "card-head-row";

  const head = document.createElement("h3");
  head.textContent = "HOME BOARD FORMATS (SMART CAMERA)";

  const learnHomeBtn = document.createElement("button");
  learnHomeBtn.type = "button";
  learnHomeBtn.className = "btn-primary btn-xs";
  learnHomeBtn.id = "btn-learn-home-format";
  learnHomeBtn.textContent = "+ LEARN HOME FORMAT";
  learnHomeBtn.addEventListener("click", () => {
    void import("@features/smart-ocr/learn-format-modal").then(
      ({ openLearnFormatModal }) => {
        openLearnFormatModal({
          scope: "home",
          onSaved: () => onRerender()
        });
      }
    );
  });

  headRow.append(head, learnHomeBtn);
  card.appendChild(headRow);

  const formats = getAllHomeBoardFormats();
  if (formats.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-note";
    empty.textContent =
      "NO CUSTOM HOME BOARD FORMATS SAVED — SMART CAMERA USES GENERIC BOARD AUTO-DETECTION";
    card.appendChild(empty);
    return card;
  }

  const stack = document.createElement("div");
  stack.className = "doc-items-stack";

  for (const fmt of formats) {
    const row = document.createElement("div");
    row.className = "doc-item-row";

    const info = document.createElement("div");
    info.style.flex = "1 1 200px";
    info.style.minWidth = "0";

    const titleLine = document.createElement("div");
    titleLine.className = "doc-item-title-line";

    const title = document.createElement("span");
    title.className = "doc-item-title";
    title.textContent = fmt.name;

    const badge = document.createElement("span");
    badge.className = "pill pill-amber";
    badge.textContent = "HOME BOARD";

    titleLine.append(title, badge);

    const meta = document.createElement("div");
    meta.className = "doc-item-meta";
    meta.textContent = fmt.columns
      .filter((c) => c.role !== "ignore")
      .map((c) => c.header)
      .join(" | ");

    info.append(titleLine, meta);

    const actions = document.createElement("div");
    actions.className = "doc-item-actions";

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "btn-secondary btn-xs";
    renameBtn.textContent = "RENAME";
    renameBtn.addEventListener("click", () => {
      openRenameHomeFormatModal(fmt, onRerender);
    });

    const qrBtn = document.createElement("button");
    qrBtn.type = "button";
    qrBtn.className = "btn-secondary btn-xs";
    qrBtn.textContent = "QR SHARE";
    qrBtn.addEventListener("click", () => {
      void shareHomeFormatViaQrOrFile(fmt);
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-danger-sm";
    delBtn.textContent = "DELETE";
    delBtn.addEventListener("click", () => {
      void (async () => {
        const ok = await openConfirmModal({
          message: `DELETE HOME BOARD FORMAT "${fmt.name}"?`,
          confirmLabel: "DELETE",
          cancelLabel: "CANCEL",
          tone: "danger"
        });
        if (!ok) return;
        await deleteHomeBoardFormat(fmt.id);
        showToast(`DELETED ${fmt.name}`, "info");
        onRerender();
      })();
    });

    actions.append(renameBtn, qrBtn, delBtn);
    row.append(info, actions);
    stack.appendChild(row);
  }

  card.appendChild(stack);
  return card;
}
