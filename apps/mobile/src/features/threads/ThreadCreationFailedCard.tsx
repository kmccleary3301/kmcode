import { T, useGT } from "gt-react-native";
import { Button } from "../../components/ui/Button";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { RaisedSurface } from "../../components/ui/RaisedSurface";

export function ThreadCreationFailedCard(props: {
  readonly reason: string;
  readonly onEditTask: () => void;
}) {
  const gt = useGT();
  return (
    <RaisedSurface floating className="gap-3 p-5">
      <Text className="font-t3-medium text-lg text-danger-foreground">
        {gt`Could not start task`}
      </Text>
      <Text className="font-sans text-sm text-foreground-secondary">{props.reason}</Text>
      <Text className="font-sans text-xs leading-normal text-foreground-secondary">
        <T>Your prompt was kept in the project draft.</T>
      </Text>
      <View className="flex-row">
        <Button label={gt`Edit task`} tone="primary" onPress={props.onEditTask} />
      </View>
    </RaisedSurface>
  );
}
