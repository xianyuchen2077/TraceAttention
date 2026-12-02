window.createPanelState = function createPanelState() {
  return {view:'home',guideOpen:false,
    tutorialFor(state){return this.guideOpen && !state?.runtime?.tutorial?.completedAt ? state?.runtime?.tutorial : null;},busy:0,flowBusy:0,closing:false,error:null,notice:'',startup:null,reflection:null,editor:null,modal:null,
    resume:null,materialTab:'practice',found:false,question:false,selfTest:false,badProposal:false,proposalDismissed:false,
    savedReflectionId:null,allTasks:false,details:new Set(),draftTimer:null,draftPromise:null,queuedNavigation:null,pendingTarget:null};
};
