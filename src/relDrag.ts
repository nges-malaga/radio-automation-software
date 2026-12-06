import { useRef } from "react";
import { IS_MANDO } from "./platform";

/**
 * Arrastre de umbrales sobre un medidor. En el mando (dedo) funciona como una
 * rueda: el valor se mueve desde donde está, tanto como se desliza el dedo,
 * sin saltar a donde se toca. Con ratón, el clic sigue llevándolo ahí.
 */
export function useRelDrag() {
  const off = useRef(0);
  return {
    /** Al tocar: `at` = coordenada del valor actual en pantalla. */
    start(client: number, at: number) {
      off.current = IS_MANDO ? at - client : 0;
    },
    /** Coordenada a usar para el valor. */
    pos(client: number) {
      return client + off.current;
    },
  };
}
