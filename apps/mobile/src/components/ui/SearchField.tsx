import { useState, type RefObject } from "react";
import { TextInput, type TextInputInstance, View } from "react-native";

import Animated, { LayoutAnimationConfig } from "react-native-reanimated";

import { SymbolView } from "./AppSymbol";
import { FADE_IN, FADE_OUT } from "./Motion";
import { PressScale } from "./PressScale";
import { useAndroidControlSizing } from "./useAndroidControlSizing";

export interface SearchFieldProps {
  readonly autoFocus?: boolean;
  readonly inputRef: RefObject<TextInputInstance | null>;
  readonly accessibilityLabel: string;
  readonly clearAccessibilityLabel: string;
  readonly placeholder: string;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly onSubmit?: () => void;
  readonly onClear?: () => void;
}

export function SearchField({
  inputRef,
  autoFocus = true,
  accessibilityLabel,
  clearAccessibilityLabel,
  placeholder,
  value,
  onChangeText,
  onSubmit,
  onClear,
}: SearchFieldProps) {
  const { scale, mediumIconSize } = useAndroidControlSizing();
  // The owner's query can reach this field several commits after a keystroke. Show the native
  // text locally and skip `value`s this field sent itself, so a late one cannot rewrite the field.
  const [field, setField] = useState({ text: value, value, sent: [] as string[] });
  if (field.value !== value) {
    const echo = field.sent.indexOf(value);
    setField(
      echo === -1
        ? { text: value, value, sent: [] }
        : { text: field.text, value, sent: field.sent.slice(echo + 1) },
    );
  }
  const changeText = (text: string) => {
    setField((current) => ({ ...current, text, sent: [...current.sent, text] }));
    onChangeText(text);
  };
  return (
    <View
      className="min-w-0 flex-1 flex-row items-center rounded-full bg-subtle"
      style={{
        minHeight: Math.max(48, 42 * scale),
        gap: 7 * scale,
        paddingHorizontal: 10.5 * scale,
      }}
    >
      <SymbolView
        name="magnifyingglass"
        size={mediumIconSize}
        tintColorClassName="accent-foreground-muted"
      />
      <TextInput
        ref={inputRef}
        accessibilityLabel={accessibilityLabel}
        autoFocus={autoFocus}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        placeholder={placeholder}
        placeholderTextColorClassName="accent-placeholder"
        selectionColorClassName="accent-focus/32"
        cursorColorClassName="accent-focus"
        selectionHandleColorClassName="accent-focus"
        className="min-w-0 flex-1 font-sans text-base text-foreground"
        style={{ minHeight: Math.max(48, 42 * scale), paddingVertical: 7 * scale }}
        value={field.text}
        onChangeText={changeText}
        onSubmitEditing={onSubmit}
      />
      <LayoutAnimationConfig skipEntering>
        <View className="size-8 items-center justify-center">
          {field.text.length > 0 ? (
            <Animated.View entering={FADE_IN} exiting={FADE_OUT}>
              <PressScale
                accessibilityLabel={clearAccessibilityLabel}
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => {
                  onClear?.();
                  changeText("");
                  inputRef.current?.focus();
                }}
                contentClassName="size-8 items-center justify-center rounded-full"
              >
                <SymbolView
                  name="xmark.circle.fill"
                  size={mediumIconSize}
                  tintColorClassName="accent-foreground-muted"
                />
              </PressScale>
            </Animated.View>
          ) : null}
        </View>
      </LayoutAnimationConfig>
    </View>
  );
}
