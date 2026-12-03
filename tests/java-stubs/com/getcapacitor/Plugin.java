
package com.getcapacitor;
import android.content.Context;
public class Plugin {
  public Context getContext(){return null;}
  public android.app.Activity getActivity(){return null;}
  protected void notifyListeners(String eventName, JSObject data){}
  public PermissionState getPermissionState(String a){return PermissionState.PROMPT;}
  protected void requestPermissionForAlias(String alias, PluginCall call, String cb){}
  public void load(){}
  protected void handleOnDestroy(){}
}
