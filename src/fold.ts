/** Texto para buscar: sin tildes ni diéresis y en minúsculas (la ñ se queda). */
export function fold(x: string | undefined | null): string {
  return (x ?? "")
    .replace(/ñ/g, "\u0001")
    .replace(/Ñ/g, "\u0001")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\u0001/g, "ñ")
    .toLowerCase();
}
