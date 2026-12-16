import { openClearLocalStorageConfirmModal as openClearModalImpl } from "@features/backup-io/backup-modals";
import { purgeAllLocalDeviceStorage } from "@features/device-guides/device-guides";

export function openClearLocalStorageConfirmModal(options: {
  readonly onExportBackupFirst: () => Promise<void> | void;
}): void {
  openClearModalImpl({
    onExportBackupFirst: options.onExportBackupFirst,
    onPurgeStorage: purgeAllLocalDeviceStorage
  });
}
