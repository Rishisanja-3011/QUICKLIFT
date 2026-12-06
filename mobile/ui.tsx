import { Pressable, StatusBar as NativeStatusBar, StyleSheet, Text } from 'react-native';

type ButtonProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
};

export function Button({ label, onPress, disabled, secondary }: ButtonProps) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }}
      onPress={onPress} disabled={disabled}
      style={({ pressed }) => [styles.button, secondary && styles.secondary,
        (disabled || pressed) && styles.dimmed]}
    >
      <Text style={secondary ? styles.secondaryText : styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

export const fare = (perSeat: string | number, seats = 1) =>
  `₹${(Math.round(Number(perSeat) * 100) * seats / 100).toFixed(2)}`;

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#0f172a' },
  content: { paddingHorizontal: 20, paddingTop: (NativeStatusBar.currentHeight ?? 0) + 16, paddingBottom: 42, gap: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  brand: { color: '#f8fafc', fontSize: 33, fontWeight: '800' },
  card: { backgroundColor: '#1e293b', borderWidth: 1, borderColor: '#334155', padding: 18, borderRadius: 18, gap: 9 },
  heading: { color: '#f8fafc', fontSize: 25, fontWeight: '700' },
  route: { color: '#f8fafc', fontSize: 19, fontWeight: '700' },
  label: { color: '#e2e8f0', fontSize: 15, fontWeight: '700' },
  muted: { color: '#bac7d9', fontSize: 15, lineHeight: 21 },
  input: { borderWidth: 1, borderColor: '#475569', borderRadius: 10, padding: 11, color: '#f8fafc', fontSize: 16 },
  counter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  button: { backgroundColor: '#00f2fe', borderRadius: 10, minHeight: 48, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10 },
  secondary: { backgroundColor: '#233850' },
  dimmed: { opacity: 0.55 },
  buttonText: { color: '#0f172a', fontWeight: '700', fontSize: 15, textAlign: 'center' },
  secondaryText: { color: '#91e9f2', fontWeight: '700', fontSize: 15, textAlign: 'center' },
  nav: { flexDirection: 'row', justifyContent: 'space-between', gap: 6 },
  navItem: { flex: 1, alignItems: 'center', paddingVertical: 13, borderBottomWidth: 2, borderBottomColor: '#334155' },
  navSelected: { borderBottomColor: '#00f2fe' },
  navLabel: { color: '#bac7d9', fontSize: 14, fontWeight: '700' },
  highlight: { color: '#00f2fe' },
  section: { color: '#f8fafc', fontSize: 19, fontWeight: '700' },
  notice: { color: '#a7f3d0', backgroundColor: '#133b36', padding: 12, borderRadius: 8 },
  error: { color: '#fecaca', backgroundColor: '#422230', padding: 12, borderRadius: 8, fontSize: 15 },
});
