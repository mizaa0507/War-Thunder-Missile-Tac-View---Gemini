import * as THREE from 'three'

export interface SkyColors {
  zenith: THREE.ColorRepresentation
  horizon: THREE.ColorRepresentation
  ground: THREE.ColorRepresentation
  sun: THREE.ColorRepresentation
}

/**
 * Camera-centred gradient sky dome. Drawn first with depth test/write disabled,
 * so it never interacts with the (logarithmic) depth buffer.
 */
export class SkyDome {
  readonly mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>

  constructor(colors: SkyColors, sunDirection: THREE.Vector3) {
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenith: { value: new THREE.Color(colors.zenith) },
        uHorizon: { value: new THREE.Color(colors.horizon) },
        uGround: { value: new THREE.Color(colors.ground) },
        uSun: { value: new THREE.Color(colors.sun) },
        uSunDir: { value: sunDirection.clone().normalize() }
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        uniform vec3 uSun;
        uniform vec3 uSunDir;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 sky = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.45));
          vec3 gnd = mix(uHorizon, uGround, pow(clamp(-h, 0.0, 1.0), 0.25));
          vec3 col = h >= 0.0 ? sky : gnd;
          // Thin bright band at the horizon + soft sun glow.
          col += uHorizon * 0.35 * exp(-abs(h) * 60.0);
          float s = max(dot(d, normalize(uSunDir)), 0.0);
          col += uSun * (pow(s, 600.0) * 4.0 + pow(s, 12.0) * 0.25);
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `
    })

    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1000, 48, 24), material)
    this.mesh.name = 'SkyDome'
    this.mesh.renderOrder = -1000
    this.mesh.frustumCulled = false
  }

  /** Keep the dome centred on the camera so it appears infinitely far away. */
  follow(camera: THREE.Camera): void {
    this.mesh.position.copy(camera.position)
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
