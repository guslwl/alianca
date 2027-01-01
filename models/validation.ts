import { z } from "zod";

export const localDate = z.iso
  .date()
  .refine((date) => !date.startsWith("0000-"), "Data inválida.");

// PostgreSQL char_length counts Unicode code points, not UTF-16 units.
export function requiredText(min: number, max: number) {
  return z
    .string()
    .trim()
    .refine(
      (value) => !value.includes("\0") && value.isWellFormed(),
      "Texto inválido.",
    )
    .refine((value) => {
      if (value.length > 2 * max) return false;
      const length = Array.from(value).length;
      return length >= min && length <= max;
    }, `Informe de ${min} a ${max} caracteres.`);
}
