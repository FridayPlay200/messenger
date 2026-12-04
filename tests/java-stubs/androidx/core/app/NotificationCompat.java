
package androidx.core.app;
public class NotificationCompat {
  public static final String CATEGORY_CALL = "call";
  public static final String CATEGORY_SERVICE = "service";
  public static final int PRIORITY_MIN = -2;
  public static final int PRIORITY_LOW = -1;
  public static class Builder {
    public Builder(android.content.Context context, String channelId) {}
    public Builder setSmallIcon(int icon) { return this; }
    public Builder setContentTitle(CharSequence title) { return this; }
    public Builder setContentText(CharSequence text) { return this; }
    public Builder setContentIntent(android.app.PendingIntent intent) { return this; }
    public Builder setOngoing(boolean ongoing) { return this; }
    public Builder setAutoCancel(boolean autoCancel) { return this; }
    public Builder setCategory(String category) { return this; }
    public Builder setPriority(int priority) { return this; }
    public Builder setShowWhen(boolean show) { return this; }
    public Builder setSilent(boolean silent) { return this; }
    public android.app.Notification build() { return null; }
  }
}
