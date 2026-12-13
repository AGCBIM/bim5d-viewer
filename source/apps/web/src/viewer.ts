/**
 * The 3D scene of the web viewer: the same xeokit scene as the Studio (studio/src/renderer/src/engine/xk-scene.ts),
 * shown in the page's canvas host.
 */
import { XkScene } from '../../studio/src/renderer/src/engine/xk-scene';
export type { ViewName, ViewStyle } from '../../studio/src/renderer/src/engine/xk-scene';
export { VIEW_STYLES } from '../../studio/src/renderer/src/engine/xk-scene';

export class Scene3D extends XkScene {
  constructor(host: HTMLElement) {
    super();
    this.attach(host);
  }
}
