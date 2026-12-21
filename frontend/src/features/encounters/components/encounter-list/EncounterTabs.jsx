import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ENCOUNTER_TABS } from './encounterListConstants';
import { EncounterTable } from './EncounterTable';

export function EncounterTabs({
  activeTab,
  encounters,
  isLoading,
  onCreateEncounter,
  onOpenEncounter,
  onTabChange,
  tabs = ENCOUNTER_TABS,
}) {
  return (
    <Tabs value={activeTab} onValueChange={onTabChange}>
      <TabsList aria-label="Encounter type" className="h-auto flex-wrap border border-border bg-card p-1">
        {tabs.map((tab) => (
          <TabsTrigger
            key={tab.value}
            value={tab.value}
            className="text-sm data-[state=active]:bg-primary dark:data-[state=active]:bg-primary data-[state=active]:text-primary-foreground rounded-lg px-3 py-1.5"
          >
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>

      {tabs.map((tab) => (
        <TabsContent key={tab.value} value={tab.value} className="mt-2">
          <EncounterTable
            encounters={encounters}
            isLoading={isLoading}
            onCreateEncounter={onCreateEncounter}
            onOpenEncounter={onOpenEncounter}
          />
        </TabsContent>
      ))}
    </Tabs>
  );
}
