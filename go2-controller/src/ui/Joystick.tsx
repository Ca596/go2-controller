import { useCallback, useRef, useState } from 'react';
import { GestureResponderEvent, StyleSheet, View } from 'react-native';

interface Props {
  size?: number;
  /** Chamado a cada movimento com x (direita +) e y (para cima +), em [-1, 1]. */
  onChange: (x: number, y: number) => void;
  disabled?: boolean;
  /** Eixos habilitados (o outro fica travado em 0). */
  axes?: 'both' | 'horizontal';
}

const DEADZONE = 0.12;

/**
 * Joystick virtual baseado em eventos de toque brutos (onTouch*), que permitem
 * dois joysticks ao mesmo tempo (o PanResponder só aceita um responder por vez).
 */
export function Joystick({ size = 150, onChange, disabled = false, axes = 'both' }: Props) {
  const radius = size / 2;
  const knob = size * 0.42;
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const touchId = useRef<number | null>(null);

  const update = useCallback(
    (locationX: number, locationY: number) => {
      let dx = locationX - radius;
      let dy = locationY - radius;
      if (axes === 'horizontal') dy = 0;
      const dist = Math.hypot(dx, dy);
      if (dist > radius) {
        dx = (dx / dist) * radius;
        dy = (dy / dist) * radius;
      }
      setPos({ x: dx, y: dy });
      let nx = dx / radius;
      let ny = -dy / radius;
      if (Math.hypot(nx, ny) < DEADZONE) {
        nx = 0;
        ny = 0;
      }
      onChange(nx, ny);
    },
    [axes, onChange, radius]
  );

  const release = useCallback(() => {
    touchId.current = null;
    setPos({ x: 0, y: 0 });
    onChange(0, 0);
  }, [onChange]);

  const onStart = (e: GestureResponderEvent) => {
    if (disabled || touchId.current !== null) return;
    const t = e.nativeEvent.changedTouches[0];
    touchId.current = t.identifier as unknown as number;
    update(t.locationX, t.locationY);
  };

  const onMove = (e: GestureResponderEvent) => {
    if (disabled || touchId.current === null) return;
    const t = e.nativeEvent.touches.find((x) => (x.identifier as unknown as number) === touchId.current);
    if (t) update(t.locationX, t.locationY);
  };

  const onEnd = (e: GestureResponderEvent) => {
    if (touchId.current === null) return;
    const ended = e.nativeEvent.changedTouches.some((x) => (x.identifier as unknown as number) === touchId.current);
    if (ended) release();
  };

  return (
    <View
      style={[styles.base, { width: size, height: size, borderRadius: radius }, disabled && styles.disabled]}
      onTouchStart={onStart}
      onTouchMove={onMove}
      onTouchEnd={onEnd}
      onTouchCancel={onEnd}
    >
      <View
        style={[
          styles.knob,
          {
            width: knob,
            height: knob,
            borderRadius: knob / 2,
            left: radius - knob / 2 + pos.x,
            top: radius - knob / 2 + pos.y,
          },
        ]}
        pointerEvents="none"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  disabled: { opacity: 0.35 },
  knob: {
    position: 'absolute',
    backgroundColor: 'rgba(255,255,255,0.75)',
  },
});
