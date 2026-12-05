/**
 * 资产占比饼图
 * mode = 'value' 看估值占比，'cost' 看月持有成本占比。
 */

import { View, Text, Dimensions, StyleSheet } from 'react-native';
import { PieChart } from 'react-native-chart-kit';
import { useAppTheme } from '@/utils/format';
import { AssetCategoryLabels } from '@/types/enums';
import type { CategoryAllocation } from '@/engine/AllocationCalculator';

const WIDTH = Dimensions.get('window').width - 64;

const PALETTE = [
  '#6C5CE7', '#00B894', '#FDCB6E', '#E17055',
  '#0984E3', '#E84393', '#00CEC9', '#A29BFE',
];

export function AllocationChart({
  rows,
  mode,
}: {
  rows: CategoryAllocation[];
  mode: 'value' | 'cost';
}) {
  const theme = useAppTheme();

  const data = rows
    .map((row, index) => ({
      name: AssetCategoryLabels[row.category] ?? '其他',
      // 用百分比当扇区数值：饼的形状一样，图例数字也不会太长
      population: mode === 'value' ? row.valueShare : row.costShare,
      color: PALETTE[index % PALETTE.length],
      legendFontColor: theme.colors.onSurfaceVariant,
      legendFontSize: 12,
    }))
    .filter((item) => item.population > 0);

  if (data.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={[styles.emptyText, { color: theme.colors.onSurfaceVariant }]}>
          暂无可展示的占比
        </Text>
      </View>
    );
  }

  return (
    <PieChart
      data={data}
      width={WIDTH}
      height={180}
      accessor="population"
      backgroundColor="transparent"
      paddingLeft="0"
      hasLegend
      chartConfig={{ color: () => theme.colors.primary }}
      style={styles.chart}
    />
  );
}

const styles = StyleSheet.create({
  chart: { marginLeft: -8 },
  empty: { height: 160, alignItems: 'center', justifyContent: 'center' },
  emptyText: { fontSize: 14 },
});
