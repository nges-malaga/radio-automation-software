/** La interfaz funciona en el navegador (gestión web del maestro), no en OmniCaster. */
export const IS_WEB = import.meta.env.VITE_WEB === "1";

/** Mando para el iPad (la interfaz de Studio servida por el propio Studio en la red del estudio). */
export const IS_MANDO = import.meta.env.VITE_MANDO === "1";

import { createContext, type ReactNode } from "react";
/** Mando: pestañas Directo / Consola, que cada vista pinta en su propia barra (sin fila aparte). */
export const MandoTabsCtx = createContext<ReactNode>(null);

/** Ratón o trackpad (no pantalla táctil): ahí sí se pone el cursor solo en un
 *  campo al abrir un panel; en táctil abriría el teclado sin pedirlo. */
export const FINE_POINTER = typeof window === "undefined" || !window.matchMedia || window.matchMedia("(pointer: fine)").matches;
