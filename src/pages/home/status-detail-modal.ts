import type { LiveBoardEntry } from "@entities/live-board/model";
import { getHomeStation3 } from "@entities/profile/store";
import { formatTime24, getStationTimezone } from "@shared/lib/format";
import { createStatusSilhouette } from "@shared/ui/icons";
import { openCustomModal } from "@shared/ui/toast-modal";

export function openLiveBoardStatusDetailModal(
  entry: LiveBoardEntry,
  onOpenAircraft: (tail: string) => void
): void {
  openCustomModal({
    id: "modal-live-board-status-detail",
    title: `STATUS DETAIL — ${entry.tail}`,
    titlePrimary: "STATUS DETAIL",
    titleSecondary: entry.tail,
    titleConnector: " — ",
    size: "sm",
    closeOnBackdrop: true,
    closeOnEscape: true,
    render: (bodyEl, handle) => {
      const card = document.createElement("div");
      card.className = "status-detail-card";

      const topRow = document.createElement("div");
      topRow.className = "status-detail-top-row";

      const tailMeta = document.createElement("div");
      tailMeta.className = "status-detail-tail-wrap";

      const tailSpan = document.createElement("span");
      tailSpan.className = "status-detail-tail";
      tailSpan.textContent = entry.tail;

      const fleetSpan = document.createElement("span");
      fleetSpan.className = "status-detail-sub";
      fleetSpan.textContent = [entry.fleet, entry.area]
        .filter(Boolean)
        .join(" • ");

      tailMeta.append(tailSpan, fleetSpan);

      const statusBadge = document.createElement("span");
      statusBadge.className = `live-board-status-pill is-${entry.status.toLowerCase()}`;
      if (entry.status === "OTS") {
        statusBadge.appendChild(createStatusSilhouette("warning"));
      } else if (entry.status === "HELP") {
        statusBadge.appendChild(createStatusSilhouette("caution"));
      }
      statusBadge.appendChild(document.createTextNode(entry.status));

      topRow.append(tailMeta, statusBadge);

      const reasonBlock = document.createElement("div");
      reasonBlock.className = "status-detail-field";
      const reasonLbl = document.createElement("div");
      reasonLbl.className = "status-detail-label";
      reasonLbl.textContent = "REASON";
      const reasonVal = document.createElement("div");
      reasonVal.className = entry.statusReason
        ? "status-detail-value sentence-case"
        : "status-detail-value";
      reasonVal.textContent = entry.statusReason || "NO REASON SPECIFIED";
      reasonBlock.append(reasonLbl, reasonVal);

      const actorBlock = document.createElement("div");
      actorBlock.className = "status-detail-field";
      const actorLbl = document.createElement("div");
      actorLbl.className = "status-detail-label";
      actorLbl.textContent = "UPDATED";
      const actorVal = document.createElement("div");
      actorVal.className = "status-detail-meta";
      const ts = entry.statusUpdatedAt || entry.lastActionAt;
      const tz = getStationTimezone(entry.stationIcao || getHomeStation3());
      const localText =
        Number.isFinite(ts) && ts > 0 ? formatTime24(ts, tz) : "--:--";
      actorVal.textContent = entry.statusUpdatedBy
        ? `${entry.statusUpdatedBy} • ${localText}`
        : localText;
      actorBlock.append(actorLbl, actorVal);

      card.append(topRow, reasonBlock, actorBlock);

      const actionsRow = document.createElement("div");
      actionsRow.className = "status-detail-actions";
      actionsRow.dataset.singleRow = "true";

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-secondary";
      closeBtn.id = "btn-status-detail-close";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", () => {
        handle.close();
      });

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn-primary";
      openBtn.id = "btn-status-detail-open-ac";
      openBtn.textContent = "OPEN AIRCRAFT";
      openBtn.addEventListener("click", () => {
        handle.close();
        onOpenAircraft(entry.tail);
      });

      actionsRow.append(closeBtn, openBtn);
      bodyEl.append(card, actionsRow);
    }
  });
}
