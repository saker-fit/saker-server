"use client";

import { useEffect, useState } from "react";

import { supabase } from "./supabaseClient";
import {
  resolveWeightUnitFromProfileUnitSystem,
  type WeightUnit,
} from "../lib/plans/weightUnits.ts";

export function usePreferredWeightUnit(userId?: string | null): WeightUnit {
  const [weightUnit, setWeightUnit] = useState<WeightUnit>("lbs");

  useEffect(() => {
    if (!userId) {
      setWeightUnit("lbs");
      return;
    }

    let cancelled = false;
    const loadWeightUnit = async () => {
      try {
        const { data } = await supabase
          .from("user_profiles")
          .select("unit_system")
          .eq("id", userId)
          .maybeSingle();

        if (!cancelled) {
          setWeightUnit(resolveWeightUnitFromProfileUnitSystem(data?.unit_system));
        }
      } catch {
        if (!cancelled) {
          setWeightUnit("lbs");
        }
      }
    };

    void loadWeightUnit();

    return () => {
      cancelled = true;
    };
  }, [userId]);

  return weightUnit;
}
