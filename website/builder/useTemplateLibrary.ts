"use client";
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from './useAuth';
import { isCanonicalTemplateReadEnabled } from '../lib/templates/featureFlags';
import type { TemplateLibraryItem } from '../lib/templates/types.ts';
import { getBundledBuilderTemplates, mapTemplateLibraryItemToWorkoutTemplate } from './templateLibrary';
import type { WorkoutTemplate } from './types.ts';
export function useTemplateLibrary() {
  const {user,loading:authLoading}=useAuth();
  const owner=user?.id ?? 'guest';
  const [generation,setGeneration]=useState(0);
  const [state,setState]=useState<{owner:string;templates:WorkoutTemplate[];loading:boolean;source:'bundled'|'canonical';error:string|null}>({owner:'guest',templates:getBundledBuilderTemplates(),loading:true,source:'bundled',error:null});
  const refresh=useCallback(()=>setGeneration(value=>value+1),[]);
  useEffect(()=>{
    if(authLoading)return;
    if(!user || !isCanonicalTemplateReadEnabled()){
      setState({owner,templates:getBundledBuilderTemplates(),loading:false,source:'bundled',error:null}); return;
    }
    const controller=new AbortController();
    setState(previous=>({owner,templates:previous.owner===owner?previous.templates:[],loading:true,source:'canonical',error:null}));
    void fetch('/api/builder/templates',{credentials:'include',cache:'no-store',signal:controller.signal})
      .then(async response=>{if(!response.ok)throw new Error('Unavailable');return response.json() as Promise<{templates:TemplateLibraryItem[];source:'canonical'|'bundled'}>;})
      .then(payload=>{if(!controller.signal.aborted)setState({owner,templates:payload.templates.map(mapTemplateLibraryItemToWorkoutTemplate),loading:false,source:payload.source,error:null});})
      .catch(()=>{if(!controller.signal.aborted)setState(previous=>({...previous,loading:false,error:'Your templates could not be loaded. Please try again.'}));});
    return ()=>controller.abort();
  },[owner,authLoading,generation]);
  return {...state,templates:state.owner===owner?state.templates:[],loading:authLoading || state.owner!==owner || state.loading,error:state.owner===owner?state.error:null,refresh};
}
