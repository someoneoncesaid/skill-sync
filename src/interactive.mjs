import { createInterface } from "node:readline/promises";
import process from "node:process";

export function canPrompt() {
  return Boolean(process.stdin.isTTY);
}

function outputLine(text) {
  process.stderr.write(`${text}\n`);
}

export async function withPrompt(callback) {
  const readline = createInterface({
    input: process.stdin,
    output: process.stderr,
    terminal: true,
  });

  const session = {
    async select({ message, choices, defaultIndex = 0 }) {
      if (!Array.isArray(choices) || choices.length === 0) {
        throw new Error("select requires at least one choice");
      }
      outputLine(message);
      choices.forEach((choice, index) => {
        const description = choice.description ? ` — ${choice.description}` : "";
        const recommended = index === defaultIndex ? " (default)" : "";
        outputLine(`  ${index + 1}) ${choice.label}${description}${recommended}`);
      });

      while (true) {
        const answer = await readline.question(`Choose 1-${choices.length} [${defaultIndex + 1}]: `);
        const trimmed = answer.trim();
        if (trimmed === "") return choices[defaultIndex];
        if (/^\d+$/.test(trimmed)) {
          const index = Number(trimmed) - 1;
          if (index >= 0 && index < choices.length) return choices[index];
        }
        outputLine(`Enter a number from 1 to ${choices.length}.`);
      }
    },

    async text({ message, defaultValue, validate }) {
      const suffix = defaultValue === undefined ? "" : ` [${defaultValue}]`;
      while (true) {
        const answer = await readline.question(`${message}${suffix}: `);
        const value = answer.trim() === "" && defaultValue !== undefined ? defaultValue : answer.trim();
        try {
          if (validate) await validate(value);
          return value;
        } catch (error) {
          if (error?.message) outputLine(error.message);
          else throw error;
        }
      }
    },

    async confirm({ message, defaultValue = false }) {
      const hint = defaultValue ? "Y/n" : "y/N";
      while (true) {
        const answer = (await readline.question(`${message} [${hint}]: `)).trim().toLowerCase();
        if (answer === "") return defaultValue;
        if (["y", "yes"].includes(answer)) return true;
        if (["n", "no"].includes(answer)) return false;
        outputLine("Enter y or n.");
      }
    },
  };

  try {
    return await callback(session);
  } finally {
    readline.close();
  }
}
