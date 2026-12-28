/**
 * A cheap walk over a FIT file's structure, done before the real decoder. A
 * small file can claim far more work than its size suggests (messages of one
 * byte, fields of no bytes, developer fields looked up in a long list), and
 * the decoder has no limits of its own.
 */

/** Honest files average 20 bytes or more a message, so 4 MB holds fewer. */
const MAX_MESSAGES = 300_000;
/** One field for every byte of the largest file. */
const MAX_FIELDS = 4 * 1024 * 1024;
/** The decoder looks through all descriptions for each developer field. */
const MAX_DEVELOPER_LOOKUPS = 100_000_000;

const FIELD_DESCRIPTION = 206;
const HEART_RATE = 132;
const HEART_RATE_FILTERED_BPM = 6;

type Definition = {
  message: number;
  size: number;
  fields: number;
  developerFields: number;
  heartRates: number;
};

export type FitScan = {
  /** False when decoding the file would take unreasonably long. */
  withinLimits: boolean;
  /** Beats in separate heart rate messages (chest straps). */
  heartRateSamples: number;
};

export function scanFitFile(buffer: Buffer): FitScan {
  let messages = 0;
  let fields = 0;
  let descriptions = 0;
  let developerLookups = 0;
  let heartRateSamples = 0;
  const result = (withinLimits: boolean) => ({ withinLimits, heartRateSamples });

  let position = 0;
  try {
    // Several FIT files may follow each other in one file.
    while (position < buffer.length) {
      const end = position + buffer.readUInt8(position) + buffer.readUInt32LE(position + 4);
      position += buffer.readUInt8(position);
      messages += 1;
      const definitions: Array<Definition | undefined> = [];

      while (position < end) {
        messages += 1;
        if (
          messages > MAX_MESSAGES ||
          fields > MAX_FIELDS ||
          developerLookups > MAX_DEVELOPER_LOOKUPS
        ) {
          return result(false);
        }

        const header = buffer.readUInt8(position);
        position += 1;
        // Compressed timestamps: the decoder stops here too.
        if (header & 0x80) return result(true);

        if (header & 0x40) {
          const message =
            buffer.readUInt8(position + 1) === 0
              ? buffer.readUInt16LE(position + 2)
              : buffer.readUInt16BE(position + 2);
          const definition: Definition = {
            message,
            size: 0,
            fields: buffer.readUInt8(position + 4),
            developerFields: 0,
            heartRates: 0,
          };
          position += 5;
          for (let index = 0; index < definition.fields; index += 1) {
            const size = buffer.readUInt8(position + 1);
            definition.size += size;
            if (buffer.readUInt8(position) === HEART_RATE_FILTERED_BPM) {
              definition.heartRates += size;
            }
            position += 3;
          }
          if (header & 0x20) {
            definition.developerFields = buffer.readUInt8(position);
            position += 1;
            for (let index = 0; index < definition.developerFields; index += 1) {
              definition.size += buffer.readUInt8(position + 1);
              position += 3;
            }
          }
          definitions[header & 0x0f] = definition;
          continue;
        }

        const definition = definitions[header & 0x0f];
        // The decoder stops at a message that was never defined.
        if (!definition) return result(true);
        position += definition.size;
        fields += definition.fields + definition.developerFields;
        developerLookups += definition.developerFields * descriptions;
        if (definition.message === FIELD_DESCRIPTION) descriptions += 1;
        if (definition.message === HEART_RATE) {
          heartRateSamples += Math.max(1, definition.heartRates);
        }
      }
      position += 2; // The checksum.
    }
  } catch (error) {
    // Cut off in the middle: the decoder reports it, and stops there as well.
    if (!(error instanceof RangeError)) throw error;
  }
  return result(true);
}
