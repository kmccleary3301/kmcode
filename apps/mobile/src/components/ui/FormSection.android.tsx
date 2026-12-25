import { AppText as Text, AppTextInput as TextInput } from "./AppText";
import { RaisedSurface } from "./RaisedSurface";
import type { FormFieldProps, FormSectionProps } from "./FormSection.types";
export type { FormFieldProps, FormSectionProps } from "./FormSection.types";

export function FormSection(props: FormSectionProps) {
  return (
    <RaisedSurface className="gap-2 p-4">
      <Text textRole="label" className="font-t3-medium text-foreground-secondary">
        {props.title}
      </Text>
      {props.children}
    </RaisedSurface>
  );
}

export function FormField({ label, ...props }: FormFieldProps) {
  return (
    <>
      {label ? <Text className="text-sm text-foreground-secondary">{label}</Text> : null}
      <TextInput {...props} />
    </>
  );
}
