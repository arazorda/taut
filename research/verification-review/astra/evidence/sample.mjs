import {next_tab} from './concise-js/Study.Tabs.mjs';
for(let count=1;count<=1000;count++) for(let active=0;active<count;active++){
  const r=next_tab({active,count});
  if(!r.ok||r.value.count!==count||r.value.active!==(active+1)%count)
    throw Error(JSON.stringify({active,count,r}));
}
