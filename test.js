import fs from "fs";
import csv from "csv-parser";
import { createObjectCsvWriter } from "csv-writer";
import { TranslateClient, TranslateTextCommand } from "@aws-sdk/client-translate";
import pLimit from "p-limit";

// =========================
// 設定ファイル読み込み
// =========================
const config = JSON.parse(fs.readFileSync("./config.json", "utf-8"));

const INPUT_FILE = config.inputFile;
const OUTPUT_PREFIX = config.outputFilePrefix;
const TARGET_COLUMNS = config.targetColumns;
const SOURCE_LANG = config.sourceLang;
const TARGET_LANGS = config.targetLangs; // ← 配列
const CONCURRENCY = config.concurrency || 5;
const REGION = config.region || "ap-northeast-1";

const translateClient = new TranslateClient({ region: REGION });
const limit = pLimit(CONCURRENCY);

// Amazon Translate
async function translateText(text, targetLang) {
  if (!text) return text;
  const command = new TranslateTextCommand({
    Text: text,
    SourceLanguageCode: SOURCE_LANG,
    TargetLanguageCode: targetLang,
  });
  const res = await translateClient.send(command);
  return res.TranslatedText;
}

// Deep translation for JSON / array
async function deepTranslate(value, translateFn) {
  if (value === null) return value;

  const type = typeof value;
  if (type === "string") return translateFn(value);
  if (type !== "object") return value;

  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => deepTranslate(item, translateFn)));
  }

  const newObj = {};
  for (const key of Object.keys(value)) {
    newObj[key] = await deepTranslate(value[key], translateFn);
  }
  return newObj;
}

// Universal column value translator
async function translateColumnValue(text, translateFn) {
  // JSON?
  try {
    const parsed = JSON.parse(text);
    const translated = await deepTranslate(parsed, translateFn);
    return JSON.stringify(translated);
  } catch (_) {}

  // Comma-separated list
  if (text.includes(",")) {
    const parts = text.split(",").map((s) => s.trim());
    const translatedParts = await Promise.all(parts.map((p) => translateFn(p)));
    return translatedParts.join(", ");
  }

  // Plain string
  return translateFn(text);
}

/******************************
 * メイン処理（複数言語対応）
 ******************************/
async function main() {
  const baseRecords = [];

  console.log(`📥 Reading CSV: ${INPUT_FILE}`);

  // Load CSV
  await new Promise((resolve) => {
    fs.createReadStream(INPUT_FILE)
      .pipe(csv())
      .on("data", (row) => baseRecords.push(row))
      .on("end", resolve);
  });

  console.log(`📄 ${baseRecords.length} rows loaded`);
  console.log(`🌐 Translating columns: ${TARGET_COLUMNS.join(", ")}`);
  console.log(`🌐 Target languages: ${TARGET_LANGS.join(", ")}`);

  // 言語ごとに処理
  for (const lang of TARGET_LANGS) {
    console.log(`\n===== 🌐 Translating to: ${lang} =====`);

    // deep copy
    const records = JSON.parse(JSON.stringify(baseRecords));

    for (const row of records) {
      for (const col of TARGET_COLUMNS) {
        if (!row[col]) continue;

        row[`${col}_${lang}`] = await limit(() =>
          translateColumnValue(row[col], async (text) => {
            return translateText(text, lang);
          })
        );
      }
    }

    // ライター設定
    const headers = Object.keys(records[0]).map((key) => ({
      id: key,
      title: key,
    }));

    for (const col of TARGET_COLUMNS) {
      headers.push({
        id: `${col}_${lang}`,
        title: `${col}_${lang}`,
      });
    }

    const outputFile = `${OUTPUT_PREFIX}_${lang}.csv`;

    const writer = createObjectCsvWriter({
      path: outputFile,
      header: headers,
    });

    console.log(`💾 Writing: ${outputFile}`);
    await writer.writeRecords(records);
  }

  console.log("\n✔ All translations completed!");
}

main().catch((err) => {
  console.error("❌ Error:", err);
});
