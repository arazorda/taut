---- MODULE Checkout ----
\* The same protocol written a second time, by hand, for comparison with explore.mjs. Nothing here is taken from the code.
\* Omits: reloads after settling, declines, amounts, and the mix-up of two orders. A tab that reloads keeps its request.
EXTENDS Naturals, FiniteSets
CONSTANTS Tabs, Repair, Idempotent      \* Repair \in {"none", "stored key", "own key"}
VARIABLES tab, req, row, ledger, charges, crashes, losses
vars == <<tab, req, row, ledger, charges, crashes, losses>>
None == "none"

Init == /\ tab = [t \in Tabs |-> "ready"] /\ req = [t \in Tabs |-> [at |-> "idle", key |-> None]]
        /\ row = [key |-> None, status |-> None] /\ ledger = {} /\ charges = 0 /\ crashes = 0 /\ losses = 0

Ask(t) == /\ tab[t] \in {"ready", "unsure"} /\ req[t].at = "idle"
          /\ tab' = [tab EXCEPT ![t] = "waiting"]
          /\ req' = [req EXCEPT ![t] = [at |-> "start", key |-> t]]
          /\ UNCHANGED <<row, ledger, charges, crashes, losses>>
Hear(t, what) == /\ tab' = [tab EXCEPT ![t] = IF @ = "waiting" THEN what ELSE @]
                 /\ req' = [req EXCEPT ![t].at = "idle"]
Start(t) == /\ req[t].at = "start"
            /\ IF row.key = None THEN /\ row' = [key |-> t, status |-> "pending"] /\ req' = [req EXCEPT ![t] = [at |-> "charge", key |-> t]] /\ UNCHANGED tab
               ELSE IF row.status = "accepted" THEN Hear(t, "paid") /\ UNCHANGED row
               ELSE /\ req' = [req EXCEPT ![t] = [at |-> "lookup", key |-> row.key]] /\ UNCHANGED <<row, tab>>
            /\ UNCHANGED <<ledger, charges, crashes, losses>>
Lookup(t) == /\ req[t].at = "lookup"
             /\ IF req[t].key \in ledger THEN req' = [req EXCEPT ![t].at = "record"] /\ UNCHANGED tab
                ELSE IF Repair = "none" THEN Hear(t, "unsure")
                ELSE req' = [req EXCEPT ![t] = [at |-> "charge", key |-> IF Repair = "own key" THEN t ELSE @.key]] /\ UNCHANGED tab
             /\ UNCHANGED <<row, ledger, charges, crashes, losses>>
Charge(t) == /\ req[t].at = "charge"
             /\ charges' = IF Idempotent /\ req[t].key \in ledger THEN charges ELSE IF charges < 2 THEN charges + 1 ELSE 2
             /\ ledger' = ledger \cup {req[t].key} /\ req' = [req EXCEPT ![t].at = "record"]
             /\ UNCHANGED <<tab, row, crashes, losses>>
Record(t) == /\ req[t].at = "record" /\ row' = [row EXCEPT !.status = "accepted"] /\ Hear(t, "paid")
             /\ UNCHANGED <<ledger, charges, crashes, losses>>
Lose(t) == /\ losses < 1 /\ tab[t] = "waiting" /\ losses' = losses + 1 /\ tab' = [tab EXCEPT ![t] = "unsure"]
           /\ UNCHANGED <<req, row, ledger, charges, crashes>>
Crash == /\ crashes < 1 /\ crashes' = crashes + 1
         /\ req' = [t \in Tabs |-> [at |-> "idle", key |-> None]]
         /\ tab' = [t \in Tabs |-> IF tab[t] = "waiting" THEN "unsure" ELSE tab[t]]
         /\ UNCHANGED <<row, ledger, charges, losses>>
Work(t) == Start(t) \/ Lookup(t) \/ Charge(t) \/ Record(t)
Next == Crash \/ \E t \in Tabs : Ask(t) \/ Work(t) \/ Lose(t)

\* Assumptions: the customer keeps asking, and a server that is up finishes its requests. At most one crash and one lost reply.
Spec == Init /\ [][Next]_vars /\ \A t \in Tabs : WF_vars(Ask(t)) /\ WF_vars(Work(t))
AtMostOnce == charges <= 1
EveryTabSettles == \A t \in Tabs : <>(tab[t] = "paid")
====
