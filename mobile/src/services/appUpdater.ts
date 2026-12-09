import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { Platform } from "react-native";

export interface AppVersionInfo {
  appVersion: string;
  runtimeVersion: string;
  channel: string;
  updateId: string | null;
  isEmbeddedLaunch: boolean;
  updatesSupported: boolean;
}

export interface OtaUpdateResult {
  status: "downloaded" | "up_to_date" | "unsupported" | "error";
  message: string;
}

export function getAppVersionInfo(): AppVersionInfo {
  const appVersion = Constants.expoConfig?.version || "1.0.0";
  const updatesSupported =
    Platform.OS !== "web" && !__DEV__ && Boolean(Updates.isEnabled);

  return {
    appVersion,
    runtimeVersion: Updates.runtimeVersion || appVersion,
    channel: Updates.channel || (__DEV__ ? "development" : "default"),
    updateId: Updates.updateId || null,
    isEmbeddedLaunch: Updates.isEmbeddedLaunch,
    updatesSupported,
  };
}

/**
 * Checks for an Over-The-Air (OTA) JS bundle update and downloads it in the background.
 * Returns "downloaded" when a new update is staged and ready for app reload.
 */
export async function checkAndFetchOtaUpdate(): Promise<OtaUpdateResult> {
  if (Platform.OS === "web") {
    return {
      status: "unsupported",
      message: "OTA updates are only supported on Android/iOS builds.",
    };
  }

  if (__DEV__ || !Updates.isEnabled) {
    return {
      status: "unsupported",
      message:
        "OTA updates are disabled in Expo Go / Dev mode. They activate automatically in EAS APK builds.",
    };
  }

  try {
    const check = await Updates.checkForUpdateAsync();
    if (!check.isAvailable) {
      return {
        status: "up_to_date",
        message: "Friday is already on the latest version.",
      };
    }

    const fetched = await Updates.fetchUpdateAsync();
    if (fetched.isNew) {
      return {
        status: "downloaded",
        message: "New update downloaded! Restart Friday to apply.",
      };
    }

    return {
      status: "up_to_date",
      message: "Friday is up to date.",
    };
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error
          ? err.message
          : "Could not check for updates right now.",
    };
  }
}

export async function reloadToApplyOtaUpdate(): Promise<void> {
  if (Platform.OS === "web" || !Updates.isEnabled) return;
  await Updates.reloadAsync();
}
