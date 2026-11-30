/** A licence the app shows: its own, or that of something in it. */
export interface LicenseEntry {
  name: string;
  /** None for what is copied into the app rather than installed. */
  version?: string;
  license: string;
  url?: string;
  text: string;
}

export const licenseTitle = (entry: LicenseEntry): string => (entry.version ? `${entry.name} ${entry.version}` : entry.name);

/** The credit above the list. The desktop's is in apps/desktop/license-documents.js. */
export const CREDITS = 'This app includes code from Switchboard by Doctly. Copyright © 2025 Doctly. Used under the MIT License. This is an independent project, not affiliated with or endorsed by Doctly.';
