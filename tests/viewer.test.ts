/** GPU resources of removed viewer objects are freed (review B6). */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { disposeTree } from '../src/viewer/viewer';

describe('disposeTree', () => {
  it('frees geometries, materials and textures of a whole object tree (sprites, groups, arrows)', () => {
    const freed: string[] = [];
    const track = <T extends THREE.EventDispatcher<{ dispose: object }>>(o: T, name: string) => {
      o.addEventListener('dispose', () => freed.push(name));
      return o;
    };
    const g = new THREE.Group();
    const tex = track(new THREE.Texture(), 'texture');
    g.add(new THREE.Sprite(track(new THREE.SpriteMaterial({ map: tex }), 'spriteMat')));
    g.add(new THREE.Mesh(track(new THREE.SphereGeometry(1), 'sphere'), track(new THREE.MeshBasicMaterial(), 'meshMat')));
    const multi = new THREE.Mesh(track(new THREE.BoxGeometry(), 'box'), [track(new THREE.MeshBasicMaterial(), 'm1'), track(new THREE.MeshBasicMaterial(), 'm2')]);
    g.add(multi);
    disposeTree(g);
    expect(new Set(freed)).toEqual(new Set(['texture', 'spriteMat', 'sphere', 'meshMat', 'box', 'm1', 'm2']));
  });
});
