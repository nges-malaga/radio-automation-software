/** La interfaz funciona en el navegador (gestión web del maestro), no en OmniCaster. */
export const IS_WEB = import.meta.env.VITE_WEB === "1";

/** Mando para el iPad (la interfaz de Studio servida por el propio Studio en la red del estudio). */
export const IS_MANDO = import.meta.env.VITE_MANDO === "1";
